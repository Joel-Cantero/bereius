import "server-only";

import { db } from "@/lib/db";
import { createHoldedClient, type HoldedClient } from "@/lib/holded/client";
import { logger } from "@/lib/logger";
import { transitionBooking } from "@/modules/booking/services/lifecycle";
import { recordBookingOperation } from "@/modules/booking/services/operations";
import {
  BookingPricingError,
  calculatePayableFinalSettlement,
  countNights,
  VAT_PERCENT,
} from "@/modules/booking/services/pricing";
import { prepareAndDeliverEstimate, priceStay } from "@/modules/booking/services/quoting";
import { resolveIntegration, type HoldedConfig } from "@/modules/booking/services/settings";
import {
  finalSettlementNotes,
  RECEIVED_ADVANCE_LINE,
  RETURNED_DEPOSIT_LINE,
  stayDescription,
  stayPhrase,
} from "@/modules/booking/wording";

export class FinalSettlementError extends Error {
  constructor(
    readonly code:
      | "unknown_booking"
      | "wrong_state"
      | "busy"
      | "missing_terms"
      | "invalid_headcount"
      | "no_balance"
      | "estimate_unverified"
      | "incomplete_configuration"
      | "delivery_failed"
      | "delivery_unknown",
  ) {
    super(code);
    this.name = "FinalSettlementError";
  }
}

/**
 * Opens the post-stay review. A sent final contract can be reopened while no
 * final payment has been applied to it.
 */
export async function startStayReview(command: {
  bookingRequestId: string;
  actorUserId: string;
}): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${command.bookingRequestId} FOR UPDATE`;
    const booking = await tx.bookingRequest.findUnique({
      where: { id: command.bookingRequestId },
      select: { state: true, finalPaymentOperation: { select: { id: true } } },
    });
    if (!booking) throw new FinalSettlementError("unknown_booking");
    if (booking.finalPaymentOperation) throw new FinalSettlementError("busy");
    if (booking.state !== "CONFIRMED" && booking.state !== "AWAITING_FINAL_PAYMENT") {
      throw new FinalSettlementError("wrong_state");
    }
    await transitionBooking(
      {
        bookingRequestId: command.bookingRequestId,
        to: "REVIEWING_STAY",
        actorUserId: command.actorUserId,
        expectedFrom: booking.state,
      },
      tx,
    );
  });
}

function settlementError(error: unknown): FinalSettlementError {
  if (error instanceof BookingPricingError) {
    if (error.code === "no_balance") return new FinalSettlementError("no_balance");
    if (error.code === "invalid_headcount") return new FinalSettlementError("invalid_headcount");
    return new FinalSettlementError("missing_terms");
  }
  throw error;
}

/**
 * Rewrites the original estimate with the stay as it happened and sends it as
 * the final contract. The booking waits for the final payment only once the
 * delivery is accepted, so an unsent contract never asks for money.
 */
export async function sendFinalContract(
  command: {
    bookingRequestId: string;
    actorUserId: string;
    finalHeadcount: number;
    creditDeposit: boolean;
    /** Only used when the booking predates stored quote terms (e.g. imported). */
    agreedUnitPriceCents?: number;
  },
  overrides: { client?: HoldedClient; config?: HoldedConfig } = {},
): Promise<void> {
  const { bookingRequestId } = command;
  const prepared = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${bookingRequestId} FOR UPDATE`;
    const booking = await tx.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      include: {
        customer: true,
        payments: { select: { id: true } },
        documents: { where: { type: "ESTIMATE" }, include: { delivery: true } },
      },
    });
    if (!booking) throw new FinalSettlementError("unknown_booking");
    if (booking.state !== "REVIEWING_STAY") throw new FinalSettlementError("wrong_state");
    const estimate = booking.documents[0];
    const unitPriceCents = booking.unitPriceCents ?? command.agreedUnitPriceCents ?? null;
    // The agreed terms and the advance payment are the only valid basis; the
    // current catalogue price is never a fallback.
    if (
      !estimate ||
      !booking.customer.holdedContactId ||
      unitPriceCents === null ||
      booking.advanceCents === null ||
      booking.depositCents === null ||
      booking.payments.length === 0
    ) {
      throw new FinalSettlementError("missing_terms");
    }
    if (estimate.delivery?.status === "IN_FLIGHT") throw new FinalSettlementError("busy");

    let settlement;
    try {
      settlement = calculatePayableFinalSettlement({
        startDate: booking.startDate,
        endDate: booking.endDate,
        actualHeadcount: command.finalHeadcount,
        agreedUnitPriceCents: unitPriceCents,
        paidAdvanceCents: booking.advanceCents,
        paidDepositCents: booking.depositCents,
        creditDeposit: command.creditDeposit,
      });
    } catch (error) {
      throw settlementError(error);
    }

    await tx.bookingRequest.update({
      where: { id: bookingRequestId },
      data: {
        unitPriceCents,
        finalHeadcount: command.finalHeadcount,
        depositCredited: command.creditDeposit,
        finalStayTotalCents: settlement.stayTotalCents,
        finalBalanceCents: settlement.balanceCents,
      },
    });
    await tx.bookingOperationEvent.create({
      data: {
        bookingRequestId,
        actorUserId: command.actorUserId,
        type: "STAY_REVIEWED",
        details: {
          headcount: { before: booking.headcount, after: command.finalHeadcount },
          depositCredited: command.creditDeposit,
          unitPriceCents,
          stayTotalCents: settlement.stayTotalCents,
          balanceCents: settlement.balanceCents,
        },
      },
    });
    // The estimate is about to change, so the earlier delivery no longer covers it.
    await tx.holdedDocument.update({ where: { id: estimate.id }, data: { sentAt: null } });
    await tx.documentDelivery.updateMany({
      where: { holdedDocumentId: estimate.id },
      data: { status: "PREPARED", attemptedAt: null, acceptedAt: null, lastFailureCode: null },
    });
    return { booking, estimate, settlement, unitPriceCents };
  });

  const { booking, estimate, settlement, unitPriceCents } = prepared;
  const resolved = overrides.config
    ? { config: overrides.config, secret: "" }
    : await resolveIntegration("HOLDED");
  const config = resolved.config;
  const client =
    overrides.client ?? createHoldedClient(resolved.secret, undefined, "booking.final-settlement");

  const remote = await client.getEstimate(estimate.holdedId, { fresh: true });
  if (!remote || remote.contactId !== booking.customer.holdedContactId) {
    throw new FinalSettlementError("estimate_unverified");
  }
  if (!config.advanceServiceId || !config.depositServiceId) {
    throw new FinalSettlementError("incomplete_configuration");
  }
  const [{ stayLine }, advanceService, depositService] = await Promise.all([
    priceStay(booking, client, config),
    client.readService(config.advanceServiceId, { fresh: true }),
    client.readService(config.depositServiceId, { fresh: true }),
  ]);
  if (!advanceService.accountId || !depositService.accountId) {
    throw new FinalSettlementError("incomplete_configuration");
  }

  const nights = countNights(booking.startDate, booking.endDate);
  const items = [
    {
      ...stayLine,
      units: settlement.units,
      price: unitPriceCents / 100,
      description: stayPhrase(booking.startDate, booking.endDate, command.finalHeadcount, nights),
    },
    {
      ...RECEIVED_ADVANCE_LINE,
      serviceId: config.advanceServiceId,
      accountId: advanceService.accountId,
      units: 1,
      price: -settlement.paidAdvanceCents / 100,
      taxes: [`s_iva_${VAT_PERCENT}`],
    },
    ...(settlement.creditedDepositCents > 0
      ? [
          {
            ...RETURNED_DEPOSIT_LINE,
            serviceId: config.depositServiceId,
            accountId: depositService.accountId,
            units: 1,
            price: -settlement.creditedDepositCents / 100,
            taxes: ["s_iva_nosujeto"],
          },
        ]
      : []),
  ];
  await client.updateEstimate(estimate.holdedId, {
    description: stayDescription(
      booking.startDate,
      booking.endDate,
      command.finalHeadcount,
      booking.boardType === "FULL_BOARD" ? "PC" : "DC",
    ),
    notes: finalSettlementNotes({
      startDate: booking.startDate,
      endDate: booking.endDate,
      headcount: command.finalHeadcount,
      nights,
      advanceCents: settlement.paidAdvanceCents,
      creditedDepositCents: settlement.creditedDepositCents,
      balanceCents: settlement.balanceCents,
    }),
    items,
  });
  const updated = await client.getEstimate(estimate.holdedId, { fresh: true });
  if (!updated || updated.totalCents !== settlement.balanceCents) {
    throw new FinalSettlementError("estimate_unverified");
  }
  if (updated.draft === true || updated.status?.trim().toLowerCase() === "draft") {
    await client.approveEstimate(estimate.holdedId);
    await recordBookingOperation(bookingRequestId, "ESTIMATE_APPROVED");
  }
  await db.holdedDocument.update({
    where: { id: estimate.id },
    data: { totalCents: settlement.balanceCents },
  });
  await recordBookingOperation(bookingRequestId, "ESTIMATE_UPDATED");

  let outcome: "accepted" | "unknown";
  try {
    outcome = await prepareAndDeliverEstimate(bookingRequestId, estimate.id, client, config);
  } catch {
    throw new FinalSettlementError("delivery_failed");
  }
  if (outcome !== "accepted") throw new FinalSettlementError("delivery_unknown");

  await transitionBooking({
    bookingRequestId,
    to: "AWAITING_FINAL_PAYMENT",
    actorUserId: command.actorUserId,
    expectedFrom: "REVIEWING_STAY",
  });
  logger.info(
    { event: "booking_final_contract_sent", bookingRequestId, units: settlement.units },
    "final contract sent",
  );
}
