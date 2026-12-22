import "server-only";

import { db } from "@/lib/db";
import {
  createHoldedClient,
  type HoldedClient,
  type HoldedDocumentLine,
  type HoldedNumberingType,
  type HoldedService,
} from "@/lib/holded/client";
import { logger } from "@/lib/logger";
import {
  deliverPreparedDocument,
  prepareDocumentDelivery,
} from "@/modules/booking/services/document-delivery";
import type { BookingTransactionClient } from "@/modules/booking/services/lifecycle";
import { claimNextJob, completeJob, type OutboxJob } from "@/modules/booking/services/outbox";
import {
  operationFailureCode,
  recordBookingOperation,
} from "@/modules/booking/services/operations";
import { paymentDeadlineFrom } from "@/modules/booking/services/payment-deadline";
import {
  calculateConfirmationAmounts,
  documentLineRate,
  grossUnitPriceCents,
  quoteStay,
  type StayQuote,
} from "@/modules/booking/services/pricing";
import { resolveIntegration, type HoldedConfig } from "@/modules/booking/services/settings";
import {
  readEstimateStay,
  requireStayRate,
  StayRateError,
} from "@/modules/booking/services/stay-rate";
import { rateForEstimate, stayRateLine } from "@/modules/booking/stay-rate";
import {
  ADVANCE_LINE,
  bookingManagementSubject,
  DEPOSIT_LINE,
  quoteNotes,
  stayDescription,
  stayPhrase as quoteStayPhrase,
} from "@/modules/booking/wording";

/** The account's series names; matched by name so no identifier is configured. */
const SERIES_NAMES: Record<HoldedNumberingType, string> = {
  estimate: "E",
  invoice: "F",
};

export const QUOTE_JOB_KIND = "booking.quote";

export function quoteJobKey(bookingRequestId: string): string {
  return `${QUOTE_JOB_KIND}:${bookingRequestId}`;
}

export async function claimApprovalQuote(
  transaction: BookingTransactionClient,
  bookingRequestId: string,
  actorUserId: string,
  send: boolean,
): Promise<OutboxJob> {
  const job = await transaction.integrationJob.create({
    data: {
      kind: QUOTE_JOB_KIND,
      idempotencyKey: quoteJobKey(bookingRequestId),
      payload: send ? { bookingRequestId } : { bookingRequestId, send: false },
      status: "CLAIMED",
      claimedAt: new Date(),
      attempts: 1,
    },
  });
  await transaction.bookingOperationEvent.create({
    data: { bookingRequestId, actorUserId, type: "QUOTE_REQUESTED" },
  });
  return job;
}

export class QuoteResendError extends Error {
  constructor(readonly code: "busy" | "wrong_state" | "delivery_unknown") {
    super(code);
    this.name = "QuoteResendError";
  }
}

export class QuoteProcessingError extends Error {
  constructor() {
    super("Quote processing failed");
    this.name = "QuoteProcessingError";
  }
}

export async function processQuoteNow(bookingRequestId: string, job: OutboxJob): Promise<void> {
  async function checkDelivery() {
    const uncertainDelivery = await db.holdedDocument.findFirst({
      where: {
        bookingRequestId,
        type: "ESTIMATE",
        delivery: { status: { in: ["UNKNOWN", "IN_FLIGHT"] } },
      },
      select: { id: true },
    });
    if (uncertainDelivery) throw new QuoteResendError("delivery_unknown");
  }

  try {
    await runQuoteJob(job);
  } catch (error) {
    await db.integrationJob.update({
      where: { id: job.id },
      data: { status: "DEAD", lastError: operationFailureCode(error) },
    });
    await checkDelivery();
    throw new QuoteProcessingError();
  }
  await completeJob(job.id);
  await checkDelivery();
}

export async function requestQuoteResend(
  bookingRequestId: string,
  actorUserId: string,
): Promise<OutboxJob> {
  const claimed = await db.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${bookingRequestId} FOR UPDATE`;
    const booking = await transaction.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      include: {
        bankPaymentOperation: { select: { status: true } },
        documents: { where: { type: "ESTIMATE" }, include: { delivery: true } },
      },
    });
    const estimate = booking?.documents[0];
    if (booking?.bankPaymentOperation && booking.bankPaymentOperation.status !== "COMPLETED") {
      throw new QuoteResendError("busy");
    }
    if (
      !booking ||
      !["AWAITING_PAYMENT", "CONFIRMED", "COMPLETED"].includes(booking.state) ||
      (!estimate && booking.state !== "AWAITING_PAYMENT")
    ) {
      throw new QuoteResendError("wrong_state");
    }
    if (estimate?.delivery && ["UNKNOWN", "IN_FLIGHT"].includes(estimate.delivery.status)) {
      throw new QuoteResendError("delivery_unknown");
    }
    if (!estimate) requireStayRate(booking.stayRate);
    const key = quoteJobKey(bookingRequestId);
    async function claim() {
      const job = await claimNextJob(new Date(), key, transaction);
      if (!job) throw new QuoteResendError("busy");
      return job;
    }
    // Resume an untouched approval with its original send preference and identity.
    const job = await transaction.integrationJob.findUnique({ where: { idempotencyKey: key } });
    if (!estimate && job?.status === "PENDING" && job.attempts === 0) {
      const resumed = await claim();
      await transaction.bookingOperationEvent.create({
        data: { bookingRequestId, actorUserId, type: "QUOTE_REQUESTED" },
      });
      return resumed;
    }
    const recentRequest = await transaction.bookingOperationEvent.findFirst({
      where: {
        bookingRequestId,
        type: "QUOTE_REQUESTED",
        createdAt: { gte: new Date(Date.now() - 60_000) },
      },
      select: { id: true },
    });
    if ((job && ["PENDING", "CLAIMED"].includes(job.status)) || recentRequest) {
      throw new QuoteResendError("busy");
    }
    // An estimate approved without email opens the payment window on its first send.
    const heldQuote = (job?.payload as { send?: unknown } | null | undefined)?.send === false;
    if (estimate && heldQuote && booking.state === "AWAITING_PAYMENT" && !booking.paymentDueAt) {
      await transaction.bookingRequest.update({
        where: { id: bookingRequestId },
        data: { paymentDueAt: paymentDeadlineFrom(new Date()) },
      });
    }
    const reset = {
      payload: {
        bookingRequestId,
        ...(!estimate && heldQuote ? { send: false } : {}),
        resend: true,
        resumeCreation:
          !estimate ||
          Boolean(
            booking.state === "AWAITING_PAYMENT" &&
            (booking.advanceCents === null || booking.depositCents === null) &&
            !estimate.sentAt &&
            !estimate.delivery,
          ),
      },
      status: "PENDING" as const,
      attempts: 0,
      claimedAt: null,
      lastError: null,
      runAfter: new Date(),
    };
    if (job) {
      const changed = await transaction.integrationJob.updateMany({
        where: { id: job.id, status: job.status },
        data: reset,
      });
      if (changed.count !== 1) throw new QuoteResendError("busy");
    } else {
      await transaction.integrationJob.create({
        data: { ...reset, kind: QUOTE_JOB_KIND, idempotencyKey: key },
      });
    }
    if (estimate) {
      await transaction.holdedDocument.update({
        where: { id: estimate.id },
        data: { sentAt: null },
      });
      await transaction.documentDelivery.updateMany({
        where: {
          holdedDocumentId: estimate.id,
          status: { in: ["ACCEPTED", "FAILED", "PREPARED"] },
        },
        data: { status: "PREPARED", attemptedAt: null, acceptedAt: null, lastFailureCode: null },
      });
    }
    await transaction.bookingOperationEvent.create({
      data: { bookingRequestId, actorUserId, type: "QUOTE_REQUESTED" },
    });
    return claim();
  });
  logger.info(
    { event: "booking_quote_resend_requested", bookingRequestId, actorUserId },
    "quote processing requested",
  );
  return claimed;
}

export class QuotingError extends Error {
  constructor(
    readonly code: "unknown_booking" | "wrong_state" | "no_service" | "incomplete_configuration",
    message: string,
  ) {
    super(message);
    this.name = "QuotingError";
  }
}

export class QuoteDeliveryPreparationError extends Error {
  constructor(readonly code: string) {
    super("Document delivery could not be prepared");
    this.name = "QuoteDeliveryPreparationError";
  }
}

export async function prepareAndDeliverEstimate(
  bookingRequestId: string,
  estimateDocumentId: string,
  client: HoldedClient,
  config: HoldedConfig,
): Promise<"accepted" | "unknown"> {
  let delivery;
  try {
    delivery = await prepareDocumentDelivery(estimateDocumentId, client);
  } catch (error) {
    const failureCode = operationFailureCode(error);
    await recordBookingOperation(bookingRequestId, "DELIVERY_FAILED", failureCode);
    throw new QuoteDeliveryPreparationError(failureCode);
  }

  if (!delivery) return "accepted";
  return deliverPreparedDocument(
    estimateDocumentId,
    client,
    config.mailTemplateId,
    bookingManagementSubject(config.language),
  );
}

async function startPaymentWindowAfterDelivery(
  booking: { id: string; state: string; paymentDueAt: Date | null },
  outcome: "accepted" | "unknown",
): Promise<void> {
  if (outcome === "accepted" && booking.state === "AWAITING_PAYMENT" && !booking.paymentDueAt) {
    await db.bookingRequest.update({
      where: { id: booking.id },
      data: { paymentDueAt: paymentDeadlineFrom(new Date()) },
    });
  }
}

/**
 * `PUT /estimates/{id}` has no `service_id` on its lines, so a replaced line
 * cannot inherit the account from its service. Every line carries the account
 * the catalogue holds, which keeps the mapping in Holded and out of here.
 */
function accountOf(service: HoldedService, label: string): string {
  if (!service.accountId) {
    throw new QuotingError(
      "incomplete_configuration",
      `The Holded ${label} service has no accounting account`,
    );
  }
  return service.accountId;
}

function requireDocumentServices(config: HoldedConfig): {
  advanceServiceId: string;
  depositServiceId: string;
} {
  if (!config.advanceServiceId || !config.depositServiceId) {
    throw new QuotingError(
      "incomplete_configuration",
      "Holded settings are missing the advance or the deposit service",
    );
  }
  return { advanceServiceId: config.advanceServiceId, depositServiceId: config.depositServiceId };
}

interface PricedBooking {
  boardType: "SELF_CATERING" | "FULL_BOARD";
  headcount: number;
  startDate: Date;
  endDate: Date;
}

export async function priceStay(
  booking: PricedBooking,
  terms: { line: HoldedDocumentLine; taxIncluded: boolean; otherLinesCents?: number },
  client: HoldedClient,
  config: HoldedConfig,
): Promise<{ quote: StayQuote; stayLine: HoldedDocumentLine; description: string }> {
  const { advanceServiceId, depositServiceId } = requireDocumentServices(config);
  const rate = documentLineRate(terms.line, terms.taxIncluded);
  if (!rate || !terms.line.accountId) throw new StayRateError("stay_rate_estimate_unverified");
  const [advanceService, depositService] = await Promise.all([
    client.readService(advanceServiceId, { fresh: true }),
    client.readService(depositServiceId, { fresh: true }),
  ]);
  accountOf(advanceService, "advance");
  accountOf(depositService, "deposit");

  const quote = quoteStay({
    headcount: booking.headcount,
    startDate: booking.startDate,
    endDate: booking.endDate,
    rate,
    otherLinesCents: terms.otherLinesCents,
    depositCents: depositService.priceCents,
  });

  const description = stayDescription(
    booking.startDate,
    booking.endDate,
    booking.headcount,
    booking.boardType === "FULL_BOARD" ? "PC" : "DC",
  );
  const stayLine: HoldedDocumentLine = {
    ...terms.line,
    units: quote.units,
    description: quoteStayPhrase(
      booking.startDate,
      booking.endDate,
      booking.headcount,
      quote.nights,
    ),
  };
  return { quote, stayLine, description };
}

/** Without a series the document is created unnumbered and stays a draft. */
async function resolveSeriesId(client: HoldedClient, type: HoldedNumberingType): Promise<string> {
  const wanted = SERIES_NAMES[type];
  const series = await client.listNumberingSeries(type);
  const match = series.find((option) => option.name.trim().toUpperCase() === wanted);

  if (!match) {
    throw new QuotingError(
      "incomplete_configuration",
      `Holded has no ${wanted} numbering series for ${type}s`,
    );
  }
  return match.id;
}

/**
 * Turns an approved booking into a Holded contact and estimate.
 *
 * Every step is guarded by persisted state, so a retry after a partial failure
 * resumes instead of duplicating. The retired workflow chained four dependent
 * calls with no compensation: a failure at the last step left an invoice issued
 * against an estimate that still showed the full amount, and nobody was told.
 */
async function generateQuote(
  job: OutboxJob,
  overrides: { client?: HoldedClient; config?: HoldedConfig } = {},
): Promise<void> {
  const payload = job.payload as {
    bookingRequestId?: unknown;
    resend?: unknown;
    resumeCreation?: unknown;
    send?: unknown;
  };
  const bookingRequestId = String(payload.bookingRequestId ?? "");
  const send = payload.send !== false;

  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    include: { customer: true, documents: { include: { delivery: { select: { status: true } } } } },
  });

  if (!booking) {
    throw new QuotingError("unknown_booking", "Booking request not found");
  }
  const linkedEstimate = booking.documents.find((document) => document.type === "ESTIMATE");
  if (
    payload.resend !== true &&
    linkedEstimate &&
    (linkedEstimate.sentAt !== null ||
      (linkedEstimate.delivery &&
        ["ACCEPTED", "UNKNOWN", "IN_FLIGHT"].includes(linkedEstimate.delivery.status)))
  ) {
    return;
  }
  if (
    booking.state !== "AWAITING_PAYMENT" &&
    !(
      payload.resend === true &&
      linkedEstimate &&
      ["CONFIRMED", "COMPLETED"].includes(booking.state)
    )
  ) {
    throw new QuotingError(
      "wrong_state",
      `Booking is in ${booking.state}; quoting expects AWAITING_PAYMENT`,
    );
  }

  const resolved = overrides.config
    ? { config: overrides.config, secret: "" }
    : await resolveIntegration("HOLDED");
  const config = resolved.config;
  const client =
    overrides.client ?? createHoldedClient(resolved.secret, undefined, "booking.quoting");

  const quoteValuesPersisted =
    linkedEstimate &&
    booking.billableUnits !== null &&
    booking.unitPriceCents !== null &&
    booking.advanceCents !== null &&
    booking.depositCents !== null;
  if (linkedEstimate && quoteValuesPersisted && payload.resend !== true) {
    const estimate = await client.getEstimate(linkedEstimate.holdedId);
    const estimateIsApproved =
      estimate?.draft === false || estimate?.status?.trim().toLowerCase() === "approved";
    if (
      !estimate ||
      !booking.customer.holdedContactId ||
      estimate.contactId !== booking.customer.holdedContactId ||
      !estimateIsApproved
    ) {
      throw new QuotingError(
        "incomplete_configuration",
        "Linked estimate could not be verified as approved",
      );
    }
    await recordBookingOperation(booking.id, "ESTIMATE_REUSED");
    if (send) {
      const outcome = await prepareAndDeliverEstimate(
        booking.id,
        linkedEstimate.id,
        client,
        config,
      );
      await startPaymentWindowAfterDelivery(booking, outcome);
    }
    return;
  }

  const quoteReady =
    linkedEstimate &&
    (payload.resumeCreation !== true ||
      booking.state !== "AWAITING_PAYMENT" ||
      (booking.advanceCents !== null && booking.depositCents !== null) ||
      linkedEstimate.sentAt !== null ||
      linkedEstimate.delivery !== null);
  if (payload.resend === true && linkedEstimate && quoteReady) {
    if (linkedEstimate.sentAt || linkedEstimate.delivery?.status === "ACCEPTED") return;
    const estimate = await client.getEstimate(linkedEstimate.holdedId);
    const estimateIsDraft =
      estimate?.draft === true || estimate?.status?.trim().toLowerCase() === "draft";
    const estimateIsApproved =
      estimate?.draft === false || estimate?.status?.trim().toLowerCase() === "approved";
    if (
      !estimate ||
      !booking.customer.holdedContactId ||
      estimate.contactId !== booking.customer.holdedContactId ||
      (!estimateIsDraft && !estimateIsApproved)
    ) {
      throw new QuotingError("incomplete_configuration", "Linked estimate could not be verified");
    }
    const corrected = await client.removeEstimateDeductions(linkedEstimate.holdedId, {
      contactId: booking.customer.holdedContactId,
      names: [DEPOSIT_LINE.name, ADVANCE_LINE.name, "Bestreta"],
      serviceIds: [config.depositServiceId, config.advanceServiceId].filter((id): id is string =>
        Boolean(id),
      ),
    });
    await recordBookingOperation(booking.id, "ESTIMATE_REUSED");
    if (corrected || estimateIsDraft) {
      await client.approveEstimate(linkedEstimate.holdedId);
      await recordBookingOperation(booking.id, "ESTIMATE_APPROVED");
    }
    const outcome = await prepareAndDeliverEstimate(booking.id, linkedEstimate.id, client, config);
    await startPaymentWindowAfterDelivery(booking, outcome);
    return;
  }

  // The settings screen allows saving the API key before the identifiers are
  // chosen, so completeness is enforced here rather than blocking that step.
  const { depositServiceId } = requireDocumentServices(config);
  const frozen = linkedEstimate ? null : requireStayRate(booking.stayRate);

  // Step 1 — contact. Skipped once the Holded identifier is known.
  let holdedContactId = booking.customer.holdedContactId;
  if (!holdedContactId) {
    const details = {
      name: booking.customer.name,
      code: booking.customer.taxId,
      email: booking.customer.email,
      phone: booking.customer.phone,
      address: booking.customer.addressLine,
      city: booking.customer.city,
      province: booking.customer.province,
      postalCode: booking.customer.postalCode,
      country: booking.customer.country,
    };
    const existing = await client.findContactByTaxId(booking.customer.taxId);

    if (existing) {
      holdedContactId = existing.id;
      if (existing.email?.toLowerCase() !== booking.customer.email.toLowerCase()) {
        await client.updateContact(existing.id, details);
      }
    } else {
      holdedContactId = (await client.createContact(details)).id;
    }

    await db.customer.update({
      where: { id: booking.customerId },
      data: { holdedContactId },
    });
  }

  const existingEstimate = linkedEstimate;
  let estimateId = existingEstimate?.holdedId ?? null;
  let estimateDocumentId = existingEstimate?.id ?? null;
  let quote: Pick<
    StayQuote,
    "units" | "unitPriceCents" | "stayTotalCents" | "advanceCents" | "depositCents"
  >;

  if (!estimateId && frozen) {
    const priced = await priceStay(
      booking,
      { line: stayRateLine(frozen), taxIncluded: frozen.taxIncluded },
      client,
      config,
    );
    quote = priced.quote;
    const estimate = await client.createEstimate({
      contactId: holdedContactId,
      description: priced.description,
      notes: quoteNotes({
        startDate: booking.startDate,
        endDate: booking.endDate,
        headcount: booking.headcount,
        nights: priced.quote.nights,
        advanceCents: priced.quote.advanceCents,
        depositCents: priced.quote.depositCents,
        amountToConfirmCents: priced.quote.amountToConfirmCents,
      }),
      language: config.language,
      paymentMethodId: config.paymentMethodId,
      numberingSeriesId: await resolveSeriesId(client, "estimate"),
      items: [priced.stayLine],
    });
    estimateId = estimate.id;

    const [document] = await db.$transaction([
      db.holdedDocument.create({
        data: {
          bookingRequestId: booking.id,
          type: "ESTIMATE",
          holdedId: estimate.id,
          documentNumber: estimate.number,
          totalCents: quote.stayTotalCents,
        },
      }),
      db.bookingRequest.update({
        where: { id: booking.id },
        data: { stayRate: { ...frozen, estimateId } },
      }),
    ]);
    estimateDocumentId = document.id;
    await recordBookingOperation(booking.id, "ESTIMATE_CREATED");
    await client.replaceEstimateLines(estimateId, [priced.stayLine]);
    await client.approveEstimate(estimateId);
    await recordBookingOperation(booking.id, "ESTIMATE_APPROVED");
  } else if (estimateId && existingEstimate) {
    const remoteEstimate = await client.getEstimate(estimateId, { fresh: true });
    const existingEstimateIsDraft =
      remoteEstimate?.draft === true || remoteEstimate?.status?.trim().toLowerCase() === "draft";
    const remoteEstimateIsApproved =
      remoteEstimate?.draft === false ||
      remoteEstimate?.status?.trim().toLowerCase() === "approved";
    if (
      !remoteEstimate ||
      remoteEstimate.contactId !== holdedContactId ||
      (!existingEstimateIsDraft && !remoteEstimateIsApproved)
    ) {
      throw new QuotingError("incomplete_configuration", "Linked estimate could not be verified");
    }
    const stored = rateForEstimate(
      booking.stayRate === null ? null : requireStayRate(booking.stayRate),
      estimateId,
    );
    let draftStayLine: HoldedDocumentLine | undefined;
    if (existingEstimateIsDraft && stored && stored.source !== "estimate") {
      // Initial generation may have stopped before replacing the draft's lines.
      const { quote: priced, stayLine } = await priceStay(
        booking,
        { line: stayRateLine(stored), taxIncluded: stored.taxIncluded },
        client,
        config,
      );
      quote = priced;
      draftStayLine = stayLine;
    } else {
      const [agreed, deposit] = await Promise.all([
        readEstimateStay(
          client,
          config,
          estimateId,
          holdedContactId,
          booking.customer.negotiatedServiceId,
          stored,
        ),
        client.readService(depositServiceId, { fresh: true }),
      ]);
      quote = {
        units: agreed.match.line.units,
        unitPriceCents: grossUnitPriceCents(agreed.match.rate),
        stayTotalCents: agreed.remote.totalCents,
        ...calculateConfirmationAmounts(agreed.remote.totalCents, deposit.priceCents),
      };
    }
    // The existing document's notes were generated from the recorded total.
    if (
      stored &&
      stored.source !== "estimate" &&
      existingEstimate.totalCents !== null &&
      existingEstimate.totalCents !== quote.stayTotalCents
    ) {
      throw new StayRateError("stay_rate_estimate_unverified");
    }
    if (draftStayLine) await client.replaceEstimateLines(estimateId, [draftStayLine]);
    await recordBookingOperation(booking.id, "ESTIMATE_REUSED");
    if (existingEstimateIsDraft) {
      await client.approveEstimate(estimateId);
      await recordBookingOperation(booking.id, "ESTIMATE_APPROVED");
    }
  } else {
    throw new StayRateError("stay_rate_required");
  }

  if (!estimateDocumentId) {
    throw new QuotingError("unknown_booking", "Estimate document was not persisted");
  }
  const verified = await client.getEstimate(estimateId, { fresh: true });
  if (
    !verified ||
    verified.id !== estimateId ||
    verified.contactId !== holdedContactId ||
    verified.totalCents !== quote.stayTotalCents ||
    (verified.draft !== false && verified.status?.trim().toLowerCase() !== "approved")
  ) {
    throw new StayRateError("stay_rate_estimate_unverified");
  }

  await db.bookingRequest.update({
    where: { id: booking.id },
    data: {
      billableUnits: quote.units,
      unitPriceCents: quote.unitPriceCents,
      advanceCents: quote.advanceCents,
      depositCents: quote.depositCents,
    },
  });

  // A held quote stays in Holded for the operator to review and send later.
  if (send) {
    const outcome = await prepareAndDeliverEstimate(booking.id, estimateDocumentId, client, config);
    await startPaymentWindowAfterDelivery(booking, outcome);
  }

  logger.info(
    {
      event: "booking_quote_issued",
      bookingRequestId: booking.id,
      units: quote.units,
      advanceCents: quote.advanceCents,
      held: !send,
    },
    "booking quote issued in Holded",
  );
}

export async function runQuoteJob(
  job: OutboxJob,
  overrides: { client?: HoldedClient; config?: HoldedConfig } = {},
): Promise<void> {
  try {
    await generateQuote(job, overrides);
  } catch (error) {
    const bookingRequestId = (job.payload as { bookingRequestId?: unknown }).bookingRequestId;
    const failureCode = operationFailureCode(error);
    const deliveryPreparationFailed = error instanceof QuoteDeliveryPreparationError;
    if (
      typeof bookingRequestId === "string" &&
      !deliveryPreparationFailed &&
      !(error instanceof QuotingError && error.code === "unknown_booking")
    ) {
      await recordBookingOperation(bookingRequestId, "QUOTE_FAILED", failureCode);
    }
    logger.warn(
      {
        event: deliveryPreparationFailed
          ? "booking_delivery_prepare_failed"
          : "booking_quote_failed",
        jobId: job.id,
        failureCode,
      },
      deliveryPreparationFailed
        ? "document delivery preparation failed"
        : "quote processing failed",
    );
    throw error;
  }
}
