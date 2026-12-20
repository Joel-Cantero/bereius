import "server-only";

import { z } from "zod";
import type { BankPaymentStage } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import {
  createHoldedClient,
  HoldedDeliveryError,
  HoldedError,
  HoldedMutationError,
} from "@/lib/holded/client";
import { logger } from "@/lib/logger";
import { holdedBankMovementSchema } from "@/modules/banking/schema";
import { isReconciledInHolded } from "@/modules/banking/services/payment-matching";
import type { BankPaymentClient } from "@/modules/banking/services/payment-operation";
import { ReconciliationError } from "@/modules/banking/services/reconciliation-error";
import {
  deliverPreparedDocument,
  prepareDocumentDelivery,
} from "@/modules/booking/services/document-delivery";
import { BookingTransitionError, transitionBooking } from "@/modules/booking/services/lifecycle";
import {
  enqueueJob,
  MAX_ATTEMPTS,
  reopenJob,
  runJobNow,
  type OutboxJob,
} from "@/modules/booking/services/outbox";
import { resolveIntegration, type HoldedConfig } from "@/modules/booking/services/settings";
import { bookingManagementSubject } from "@/modules/booking/wording";

export const FINAL_PAYMENT_JOB_KIND = "banking.final-payment";

export function finalPaymentJobKey(operationId: string): string {
  return `${FINAL_PAYMENT_JOB_KIND}:${operationId}`;
}

export type FinalPaymentOutcome = "completed" | "payment_failed" | "requires_review";

const INVOICE_READ_RETRIES = 5;
const INVOICE_READ_DELAY_MS = 1_000;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

class FinalPaymentBlocked extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Runs the final invoice, payment, reconciliation and delivery in the current request. */
export async function processFinalPaymentNow(operationId: string): Promise<FinalPaymentOutcome> {
  try {
    await runJobNow(finalPaymentJobKey(operationId), runFinalPaymentJob);
  } catch {
    logger.warn({ event: "final_payment_run_failed", operationId }, "Final payment failed");
  }
  const operation = await db.finalPaymentOperation.findUnique({
    where: { id: operationId },
    select: { status: true },
  });
  if (!operation) return "payment_failed";
  if (operation.status === "COMPLETED") return "completed";
  return ["UNKNOWN", "BLOCKED"].includes(operation.status) ? "requires_review" : "payment_failed";
}

/** Continues a booking's unfinished final payment on the operator's request. */
export async function resumeFinalPayment(bookingRequestId: string): Promise<FinalPaymentOutcome> {
  const operation = await db.finalPaymentOperation.findUnique({
    where: { bookingRequestId },
    select: { id: true, status: true, stage: true },
  });
  if (!operation) throw new ReconciliationError("not_found");
  // Nothing has changed in Holded before the first stage completes, so a block there
  // (for example a movement the operator has since unreconciled) can safely run again.
  if (operation.status === "BLOCKED" && operation.stage === "PREPARED") {
    const reopened = await db.finalPaymentOperation.updateMany({
      where: { id: operation.id, status: "BLOCKED", stage: "PREPARED" },
      data: { status: "PENDING", lastFailureCode: null },
    });
    if (reopened.count !== 1) return "requires_review";
  } else if (["UNKNOWN", "BLOCKED"].includes(operation.status)) return "requires_review";
  await reopenJob(finalPaymentJobKey(operation.id), { includeSucceeded: true });
  return processFinalPaymentNow(operation.id);
}

/**
 * Starts the final payment with the movement an operator chose. Only an
 * unused incoming transfer for exactly the agreed balance qualifies.
 */
export async function beginFinalPayment(command: {
  bookingRequestId: string;
  movementId: string;
  actorUserId: string;
}): Promise<{ bookingRequestId: string; operationId: string }> {
  try {
    return await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${command.bookingRequestId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "BankMovement" WHERE "id" = ${command.movementId} FOR UPDATE`;
      const [booking, movement] = await Promise.all([
        tx.bookingRequest.findUnique({
          where: { id: command.bookingRequestId },
          include: {
            customer: true,
            finalPaymentOperation: true,
            documents: { where: { type: { in: ["ESTIMATE", "FINAL_INVOICE"] } } },
          },
        }),
        tx.bankMovement.findUnique({
          where: { id: command.movementId },
          include: { payment: true, paymentOperation: true, finalPaymentOperation: true },
        }),
      ]);
      if (!booking || !movement) throw new ReconciliationError("not_found");
      if (
        booking.state !== "AWAITING_FINAL_PAYMENT" ||
        booking.finalPaymentOperation ||
        booking.finalBalanceCents === null
      ) {
        throw new ReconciliationError("state_changed");
      }
      if (movement.payment || movement.paymentOperation || movement.finalPaymentOperation)
        throw new ReconciliationError("movement_already_used");
      if (isReconciledInHolded(movement))
        throw new ReconciliationError("movement_reconciled_in_holded");
      const estimate = booking.documents.find((doc) => doc.type === "ESTIMATE");
      if (
        !estimate ||
        !booking.customer.holdedContactId ||
        booking.documents.some((doc) => doc.type === "FINAL_INVOICE") ||
        movement.direction !== "INCOME" ||
        movement.currency !== "EUR"
      ) {
        throw new ReconciliationError("movement_ineligible");
      }
      if (movement.amountMinor !== BigInt(booking.finalBalanceCents))
        throw new ReconciliationError("amount_mismatch");
      await tx.bankReconciliationProposal.updateMany({
        where: { movementId: movement.id, status: "PENDING" },
        data: {
          status: "INVALIDATED",
          invalidatedAt: new Date(),
          invalidationCode: "SIBLING_CONFIRMED",
        },
      });
      const operation = await tx.finalPaymentOperation.create({
        data: {
          bookingRequestId: booking.id,
          movementId: movement.id,
          actorUserId: command.actorUserId,
          amountCents: booking.finalBalanceCents,
          receivedAt: movement.bookingDate,
          reference: movement.narrative,
          contactId: booking.customer.holdedContactId,
          estimateId: estimate.holdedId,
        },
      });
      await enqueueJob(
        {
          kind: FINAL_PAYMENT_JOB_KIND,
          idempotencyKey: finalPaymentJobKey(operation.id),
          payload: { operationId: operation.id },
        },
        tx,
      );
      return { bookingRequestId: booking.id, operationId: operation.id };
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      throw new ReconciliationError("movement_already_used");
    }
    throw error;
  }
}

async function readMovement(
  client: BankPaymentClient,
  input: { accountId: string; movementId: string; startDate: string },
) {
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < 200; page += 1) {
    const result = await client.listBankMovements({
      accountId: input.accountId,
      startDate: input.startDate,
      cursor,
    });
    const row = result.items.find((item) => item.id === input.movementId);
    if (row) {
      const parsed = holdedBankMovementSchema.safeParse(row);
      if (!parsed.success) throw new FinalPaymentBlocked("invalid_remote_movement");
      return parsed.data;
    }
    if (!result.hasMore) break;
    if (!result.cursor || cursors.has(result.cursor))
      throw new FinalPaymentBlocked("invalid_remote_cursor");
    cursors.add(result.cursor);
    cursor = result.cursor;
  }
  throw new FinalPaymentBlocked("remote_movement_missing");
}

export async function runFinalPaymentJob(
  job: OutboxJob,
  overrides: {
    client?: BankPaymentClient;
    config?: HoldedConfig;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<void> {
  const { operationId } = z
    .object({ operationId: z.string().min(1) })
    .strict()
    .parse(job.payload);
  const include = {
    movement: { include: { account: true } },
    bookingRequest: { include: { customer: true } },
  } as const;
  let operation = await db.finalPaymentOperation.findUniqueOrThrow({
    where: { id: operationId },
    include,
  });
  if (["UNKNOWN", "BLOCKED", "COMPLETED"].includes(operation.status)) return;
  if (operation.status === "IN_FLIGHT") {
    await db.finalPaymentOperation.updateMany({
      where: { id: operationId, status: "IN_FLIGHT" },
      data: { status: "UNKNOWN", lastFailureCode: "interrupted_mutation" },
    });
    logger.warn(
      { event: "final_payment_unknown", operationId },
      "Interrupted final payment parked",
    );
    return;
  }
  const accountId = operation.movement.account.holdedAccountId;
  const bankInput = { accountId, movementId: operation.movement.holdedMovementId };
  const valueDate = operation.movement.valueDate;
  // Holded can omit a movement when the lookup starts after its value date.
  const movementStartDate = (
    valueDate && valueDate < operation.receivedAt ? valueDate : operation.receivedAt
  )
    .toISOString()
    .slice(0, 10);

  async function advance(stage: BankPaymentStage, data: { invoiceId?: string } = {}) {
    await db.$transaction(async (tx) => {
      const changed = await tx.finalPaymentOperation.updateMany({
        where: {
          id: operationId,
          stage: operation.stage,
          status: { in: ["IN_FLIGHT", "PENDING", "FAILED"] },
        },
        data: { stage, status: "PENDING", lastFailureCode: null, ...data },
      });
      if (changed.count !== 1) throw new FinalPaymentBlocked("operation_changed");
      operation = await tx.finalPaymentOperation.findUniqueOrThrow({
        where: { id: operationId },
        include,
      });
    });
  }

  async function mutate(stage: BankPaymentStage, action: () => Promise<void | { id: string }>) {
    const claimed = await db.finalPaymentOperation.updateMany({
      where: { id: operationId, stage: operation.stage, status: { in: ["PENDING", "FAILED"] } },
      data: { status: "IN_FLIGHT", attemptedAt: new Date(), lastFailureCode: null },
    });
    if (claimed.count !== 1) throw new FinalPaymentBlocked("operation_changed");
    try {
      const result = await action();
      await advance(stage, result ? { invoiceId: result.id } : {});
    } catch (error) {
      const definitive =
        error instanceof HoldedMutationError && error.outcome === "definitive_failure";
      await db.finalPaymentOperation.updateMany({
        where: { id: operationId, stage: operation.stage, status: "IN_FLIGHT" },
        data: {
          status: definitive ? "FAILED" : "UNKNOWN",
          lastFailureCode: error instanceof HoldedError ? error.code : "mutation_outcome_unknown",
        },
      });
      if (definitive) throw error;
      throw new FinalPaymentBlocked("mutation_outcome_unknown");
    }
  }

  async function complete() {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${operation.bookingRequestId} FOR UPDATE`;
      const fresh = await tx.finalPaymentOperation.findUniqueOrThrow({
        where: { id: operationId },
      });
      if (fresh.status === "COMPLETED") return;
      if (fresh.stage !== "SENT" || !["PENDING", "FAILED"].includes(fresh.status)) {
        throw new FinalPaymentBlocked("operation_changed");
      }
      const document = await tx.holdedDocument.findUnique({
        where: {
          bookingRequestId_type: {
            bookingRequestId: operation.bookingRequestId,
            type: "FINAL_INVOICE",
          },
        },
        include: { delivery: { select: { status: true } } },
      });
      if (
        !document ||
        document.holdedId !== fresh.invoiceId ||
        (!document.sentAt && document.delivery?.status !== "ACCEPTED")
      ) {
        throw new FinalPaymentBlocked("delivery_not_verified");
      }
      const actor = await tx.user.findUnique({
        where: { id: operation.actorUserId },
        select: { id: true },
      });
      await tx.payment.create({
        data: {
          bookingRequestId: operation.bookingRequestId,
          bankMovementId: operation.movementId,
          amountCents: operation.amountCents,
          receivedAt: operation.receivedAt,
          reference: operation.reference,
          recordedById: actor?.id ?? null,
        },
      });
      await transitionBooking(
        {
          bookingRequestId: operation.bookingRequestId,
          to: "COMPLETED",
          actorUserId: actor?.id ?? null,
          expectedFrom: "AWAITING_FINAL_PAYMENT",
          finalPaymentOperationId: operationId,
        },
        tx,
      );
      await tx.finalPaymentOperation.update({
        where: { id: operationId },
        data: { stage: "COMPLETED", status: "COMPLETED", completedAt: new Date() },
      });
    });
  }

  try {
    if (operation.stage === "SENT") {
      await complete();
      return;
    }
    const resolved = overrides.config
      ? { config: overrides.config, secret: "" }
      : await resolveIntegration("HOLDED");
    const client =
      overrides.client ?? createHoldedClient(resolved.secret, undefined, "banking.final-payment");
    const config = resolved.config;
    const booking = operation.bookingRequest;
    if (booking.finalBalanceCents !== operation.amountCents) {
      throw new FinalPaymentBlocked("missing_settlement_terms");
    }

    async function verifyMovement(reconciled = false) {
      const movement = await readMovement(client, { ...bankInput, startDate: movementStartDate });
      if (
        movement.banking_account_id !== accountId ||
        movement.currency !== "EUR" ||
        movement.amount !== (operation.amountCents / 100).toFixed(2) ||
        movement.booking_date.slice(0, 10) !== operation.receivedAt.toISOString().slice(0, 10) ||
        (movement.status === "reconciled") !== reconciled
      ) {
        throw new FinalPaymentBlocked("remote_movement_changed");
      }
    }

    if (operation.stage === "PREPARED") {
      const [estimate, , series] = await Promise.all([
        client.getEstimate(operation.estimateId, { fresh: true }),
        verifyMovement(),
        client.listNumberingSeries("invoice"),
      ]);
      if (
        !estimate ||
        estimate.contactId !== operation.contactId ||
        estimate.draft !== false ||
        estimate.totalCents !== operation.amountCents
      ) {
        throw new FinalPaymentBlocked("estimate_not_approved");
      }
      const numberingSeriesId = series.find((item) => item.name.trim().toUpperCase() === "F")?.id;
      if (!numberingSeriesId) throw new FinalPaymentBlocked("missing_invoice_series");
      await mutate("CONVERTED", () =>
        client.convertEstimateToInvoice({
          estimateId: operation.estimateId,
          date: operation.createdAt,
          numberingSeriesId,
        }),
      );
    }
    const convertedInvoiceId = operation.invoiceId;
    if (!convertedInvoiceId) throw new FinalPaymentBlocked("invoice_missing");
    const invoiceId = convertedInvoiceId;

    async function verifyReceipt() {
      const paid = await client.getInvoiceEvidence(invoiceId);
      const receipt = paid.payments[0];
      if (
        paid.source?.id !== operation.estimateId ||
        paid.source.doc_type !== "estimate" ||
        paid.draft ||
        paid.paidCents !== operation.amountCents ||
        paid.pendingCents !== 0 ||
        paid.payments.length !== 1 ||
        !receipt ||
        receipt.amountCents !== operation.amountCents ||
        receipt.bankId !== accountId ||
        receipt.date !== operation.receivedAt.toISOString().slice(0, 10) ||
        (operation.collectionId !== null && operation.collectionId !== receipt.id)
      ) {
        throw new FinalPaymentBlocked("payment_not_verified");
      }
      return receipt;
    }

    // A freshly converted invoice can take a few seconds to become readable in Holded.
    let evidence: Awaited<ReturnType<BankPaymentClient["getInvoiceEvidence"]>> | undefined;
    for (let attempt = 0; !evidence; attempt += 1) {
      try {
        evidence = await client.getInvoiceEvidence(invoiceId);
      } catch (error) {
        if (
          !(error instanceof HoldedError && error.code === "not_found") ||
          attempt >= INVOICE_READ_RETRIES
        )
          throw error;
        await (overrides.sleep ?? sleep)(INVOICE_READ_DELAY_MS * (attempt + 1));
      }
    }
    if (evidence.source?.id !== operation.estimateId || evidence.source.doc_type !== "estimate") {
      throw new FinalPaymentBlocked("invoice_source_mismatch");
    }
    // The converted estimate already carries the final contract's lines, so the
    // invoice is kept as Holded produced it; only its total is verified.
    if (operation.stage === "CONVERTED") {
      if (!evidence.draft || evidence.paidCents !== 0)
        throw new FinalPaymentBlocked("invoice_not_editable");
      await advance("CONFIGURED");
    }
    const invoice = await client.getInvoice(invoiceId);
    if (
      !invoice ||
      invoice.id !== invoiceId ||
      invoice.contactId !== operation.contactId ||
      invoice.totalCents !== operation.amountCents
    ) {
      throw new FinalPaymentBlocked("invoice_amounts_mismatch");
    }
    if (operation.stage === "CONFIGURED") {
      if (!evidence.draft || evidence.paidCents !== 0)
        throw new FinalPaymentBlocked("invoice_not_editable");
      await mutate("APPROVED", () => client.approveInvoice(invoiceId));
    }
    if (operation.stage === "APPROVED") {
      await verifyMovement();
      const before = await client.getInvoiceEvidence(invoiceId);
      if (
        before.draft ||
        before.paidCents !== 0 ||
        before.payments.length !== 0 ||
        before.pendingCents !== operation.amountCents
      ) {
        throw new FinalPaymentBlocked("invoice_payment_conflict");
      }
      await mutate("PAID", () =>
        client.registerInvoicePayment(invoiceId, {
          amountCents: operation.amountCents,
          accountId,
          date: operation.receivedAt,
        }),
      );
    }
    if (operation.stage === "PAID") {
      await verifyMovement();
      const receipt = await verifyReceipt();
      await db.finalPaymentOperation.update({
        where: { id: operationId },
        data: { collectionId: receipt.id },
      });
      await mutate("RECONCILED", () =>
        client.reconcileBankPayment({ ...bankInput, collectionId: receipt.id }),
      );
    }
    if (operation.stage === "RECONCILED") {
      await verifyMovement(true);
      await verifyReceipt();
      // Holded numbers an invoice only when it is approved, after the earlier read.
      const documentNumber = (await client.getInvoice(invoiceId))?.number ?? invoice.number;
      const document = await db.holdedDocument.upsert({
        where: {
          bookingRequestId_type: {
            bookingRequestId: operation.bookingRequestId,
            type: "FINAL_INVOICE",
          },
        },
        create: {
          bookingRequestId: operation.bookingRequestId,
          type: "FINAL_INVOICE",
          holdedId: invoiceId,
          documentNumber,
          totalCents: operation.amountCents,
        },
        update: {},
      });
      if (document.holdedId !== invoiceId) throw new FinalPaymentBlocked("local_invoice_conflict");
      const customer = await db.customer.findUniqueOrThrow({
        where: { id: booking.customerId },
      });
      if (customer.holdedContactId !== operation.contactId)
        throw new FinalPaymentBlocked("fiscal_contact_changed");
      await prepareDocumentDelivery(document.id, client);
      if (
        (await deliverPreparedDocument(
          document.id,
          client,
          undefined,
          bookingManagementSubject(config.language),
        )) !== "accepted"
      ) {
        throw new FinalPaymentBlocked("delivery_unknown");
      }
      await advance("SENT");
      await complete();
    }
  } catch (error) {
    if (error instanceof FinalPaymentBlocked && error.code === "operation_changed") return;
    if (error instanceof HoldedDeliveryError && error.deliveryOutcome === "unknown") {
      await db.finalPaymentOperation.updateMany({
        where: { id: operationId, status: { in: ["PENDING", "FAILED"] } },
        data: { status: "UNKNOWN", lastFailureCode: "delivery_unknown" },
      });
      logger.warn(
        { event: "final_payment_delivery_unknown", operationId },
        "Final invoice delivery requires review",
      );
      return;
    }
    if (error instanceof FinalPaymentBlocked || error instanceof BookingTransitionError) {
      const code = error instanceof FinalPaymentBlocked ? error.code : "state_changed";
      await db.finalPaymentOperation.updateMany({
        where: { id: operationId, status: { notIn: ["UNKNOWN", "COMPLETED"] } },
        data: {
          status: code === "delivery_unknown" ? "UNKNOWN" : "BLOCKED",
          lastFailureCode: code,
        },
      });
      logger.warn(
        { event: "final_payment_blocked", operationId, code },
        "Final payment requires review",
      );
      return;
    }
    logger.warn(
      {
        event: "final_payment_failed",
        operationId,
        code: error instanceof HoldedError ? error.code : "unexpected",
      },
      "Final payment will retry",
    );
    await db.finalPaymentOperation.updateMany({
      where: { id: operationId, status: { in: ["PENDING", "FAILED"] } },
      data: {
        status: job.attempts >= MAX_ATTEMPTS ? "BLOCKED" : "FAILED",
        lastFailureCode: error instanceof HoldedError ? error.code : "unexpected",
      },
    });
    throw error;
  }
}
