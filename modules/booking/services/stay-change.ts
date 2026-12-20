import "server-only";

import { z } from "zod";

import type { BookingState } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { createHoldedClient, type HoldedClient } from "@/lib/holded/client";
import { logger } from "@/lib/logger";
import { BookingTransitionError } from "@/modules/booking/services/lifecycle";
import {
  enqueueJob,
  reopenJob,
  runJobNow,
  STALE_CLAIM_MS,
  type OutboxJob,
} from "@/modules/booking/services/outbox";
import {
  operationFailureCode,
  recordBookingOperation,
} from "@/modules/booking/services/operations";
import { paymentDeadlineFrom } from "@/modules/booking/services/payment-deadline";
import {
  prepareAndDeliverEstimate,
  priceStay,
  QuoteDeliveryPreparationError,
  quoteJobKey,
} from "@/modules/booking/services/quoting";
import { resolveIntegration, type HoldedConfig } from "@/modules/booking/services/settings";
import {
  readEstimateStay,
  requireStayRate,
  StayRateError,
} from "@/modules/booking/services/stay-rate";
import { rateForEstimate, stayRateLine } from "@/modules/booking/stay-rate";
import { quoteNotes } from "@/modules/booking/wording";
import { GOOGLE_CALENDAR_BOOKING_UPDATE_JOB_KIND } from "@/modules/calendar/constants";
import {
  googleCalendarBookingUpdateJobKey,
  runGoogleCalendarBookingUpdateJob,
} from "@/modules/calendar/services/booking-sync";

export const STAY_CHANGE_JOB_KIND = "booking.stay-change";

/**
 * A stay can change until its post-stay review starts; from then on the final
 * contract carries the settlement lines a stay edit would overwrite.
 */
export const STAY_EDITABLE_STATES: readonly BookingState[] = [
  "IN_REVIEW",
  "AWAITING_PAYMENT",
  "CONFIRMED",
];

/** Bookings that hold the house and therefore conflict with a changed stay. */
const OCCUPYING_STATES: readonly BookingState[] = [
  "AWAITING_PAYMENT",
  "CONFIRMED",
  "REVIEWING_STAY",
  "AWAITING_FINAL_PAYMENT",
];

/** Once the advance is paid it stays as charged; the difference is settled at the end. */
const ADVANCE_SETTLED_STATES: readonly BookingState[] = ["CONFIRMED"];

export function stayChangeJobKey(bookingRequestId: string, changeId: string): string {
  return `${STAY_CHANGE_JOB_KIND}:${bookingRequestId}:${changeId}`;
}

function stayJobsOf(bookingRequestId: string) {
  return [
    {
      kind: STAY_CHANGE_JOB_KIND,
      idempotencyKey: { startsWith: `${STAY_CHANGE_JOB_KIND}:${bookingRequestId}:` },
    },
    {
      kind: GOOGLE_CALENDAR_BOOKING_UPDATE_JOB_KIND,
      idempotencyKey: {
        startsWith: `${GOOGLE_CALENDAR_BOOKING_UPDATE_JOB_KIND}:${bookingRequestId}:`,
      },
    },
  ];
}

/**
 * Stay jobs run inside the request that records them; nothing drains them later.
 * One left PENDING or CLAIMED past the stale window belongs to a request that was
 * cut off, so it is retryable like a failed one rather than still running.
 */
function unfinishedStayJobs(now: Date) {
  const cutoff = new Date(now.getTime() - STALE_CLAIM_MS);
  return [
    { status: "DEAD" as const },
    { status: "PENDING" as const, createdAt: { lt: cutoff } },
    { status: "CLAIMED" as const, claimedAt: { lt: cutoff } },
  ];
}

function runningStayJobs(now: Date) {
  const cutoff = new Date(now.getTime() - STALE_CLAIM_MS);
  return [
    { status: "PENDING" as const, createdAt: { gte: cutoff } },
    { status: "CLAIMED" as const, claimedAt: { gte: cutoff } },
  ];
}

export interface StayOverlap {
  id: string;
  customerName: string;
  startDate: Date;
  endDate: Date;
}

export class StayChangeError extends Error {
  constructor(
    readonly code: "busy" | "overlap",
    readonly overlaps: StayOverlap[] = [],
  ) {
    super(code);
    this.name = "StayChangeError";
  }
}

export interface UpdateStayCommand {
  bookingRequestId: string;
  actorUserId: string;
  expectedUpdatedAt: Date;
  startDate: Date;
  endDate: Date;
  headcount: number;
  /** The operator saw the overlapping bookings and chose to save anyway. */
  acknowledgeOverlap?: boolean;
}

export interface StayChangeOutcome {
  changed: boolean;
  /** Execution records to run now, in order: the estimate, then the calendar. */
  jobKeys: string[];
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Records a new stay and the follow-up work it requires.
 *
 * The booking row is locked, so a concurrent payment, approval or second editor
 * either sees the old stay or waits for the new one. The Holded estimate and the
 * Google Calendar event are changed by the returned jobs, outside the lock.
 */
export async function updateBookingStay({
  bookingRequestId,
  actorUserId,
  expectedUpdatedAt,
  startDate,
  endDate,
  headcount,
  acknowledgeOverlap = false,
}: UpdateStayCommand): Promise<StayChangeOutcome> {
  const outcome = await db.$transaction(async (transaction) => {
    await transaction.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${bookingRequestId} FOR UPDATE`;
    const booking = await transaction.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      select: {
        state: true,
        startDate: true,
        endDate: true,
        headcount: true,
        updatedAt: true,
        payments: { take: 1, select: { id: true } },
        bankPaymentOperation: { select: { status: true } },
        googleCalendarEvent: { select: { status: true } },
        calendarLink: { select: { id: true, eventTitle: true, sourceKey: true, eventKey: true } },
        documents: {
          where: { type: "ESTIMATE" },
          select: { id: true, sentAt: true, delivery: { select: { status: true } } },
        },
      },
    });
    if (!booking || !STAY_EDITABLE_STATES.includes(booking.state)) {
      throw new BookingTransitionError("state_changed", "The stay is no longer editable");
    }
    if (booking.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
      throw new BookingTransitionError(
        "state_changed",
        "The request was updated since opening the editor",
      );
    }
    const datesChanged =
      booking.startDate.getTime() !== startDate.getTime() ||
      booking.endDate.getTime() !== endDate.getTime();
    if (!datesChanged && booking.headcount === headcount) {
      return { changed: false, jobKeys: [] };
    }

    const estimate = booking.documents[0];
    const quoteJob = await transaction.integrationJob.findUnique({
      where: { idempotencyKey: quoteJobKey(bookingRequestId) },
      select: { status: true },
    });
    const now = new Date();
    const runningStayJob = await transaction.integrationJob.findFirst({
      where: { AND: [{ OR: stayJobsOf(bookingRequestId) }, { OR: runningStayJobs(now) }] },
      select: { id: true },
    });
    // A paid booking awaiting its calendar reservation would confirm the old stay.
    const confirming = booking.state === "AWAITING_PAYMENT" && booking.payments.length > 0;
    if (
      (booking.bankPaymentOperation && booking.bankPaymentOperation.status !== "COMPLETED") ||
      (quoteJob && ["PENDING", "CLAIMED"].includes(quoteJob.status)) ||
      (estimate?.delivery && ["IN_FLIGHT", "UNKNOWN"].includes(estimate.delivery.status)) ||
      runningStayJob ||
      confirming
    ) {
      throw new StayChangeError("busy");
    }

    if (datesChanged) {
      const overlapping = await transaction.bookingRequest.findMany({
        where: {
          id: { not: bookingRequestId },
          state: { in: [...OCCUPYING_STATES] },
          startDate: { lt: endDate },
          endDate: { gt: startDate },
        },
        orderBy: { startDate: "asc" },
        take: 10,
        select: { id: true, startDate: true, endDate: true, customer: { select: { name: true } } },
      });
      if (overlapping.length > 0 && !acknowledgeOverlap) {
        throw new StayChangeError(
          "overlap",
          overlapping.map((other) => ({
            id: other.id,
            customerName: other.customer.name,
            startDate: other.startDate,
            endDate: other.endDate,
          })),
        );
      }
    }

    await transaction.bookingRequest.update({
      where: { id: bookingRequestId },
      data: {
        startDate,
        endDate,
        headcount,
        updatedAt: new Date(Math.max(Date.now(), booking.updatedAt.getTime() + 1)),
      },
    });
    const change = await transaction.bookingOperationEvent.create({
      data: {
        bookingRequestId,
        actorUserId,
        type: "STAY_CHANGED",
        details: {
          before: {
            startDate: day(booking.startDate),
            endDate: day(booking.endDate),
            headcount: booking.headcount,
          },
          after: { startDate: day(startDate), endDate: day(endDate), headcount },
        },
      },
      select: { id: true },
    });

    // A manually linked ICS event described the old dates.
    if (datesChanged && booking.calendarLink) {
      await transaction.calendarBookingLink.delete({ where: { id: booking.calendarLink.id } });
      await transaction.calendarBookingAuditEvent.create({
        data: {
          bookingRequestId,
          actorUserId,
          action: "UNLINKED",
          eventTitle: booking.calendarLink.eventTitle,
          sourceKey: booking.calendarLink.sourceKey,
          eventKey: booking.calendarLink.eventKey,
        },
      });
    }
    // Proposed bank matches were judged against the old amount.
    if (booking.state === "AWAITING_PAYMENT") {
      await transaction.bankReconciliationProposal.updateMany({
        where: { status: "PENDING", bookingRequestId },
        data: {
          status: "INVALIDATED",
          invalidatedAt: new Date(),
          invalidationCode: "STAY_CHANGED",
        },
      });
    }
    // Only the newest change matters: its jobs read the current stay.
    await transaction.integrationJob.updateMany({
      where: { AND: [{ OR: stayJobsOf(bookingRequestId) }, { OR: unfinishedStayJobs(now) }] },
      data: { status: "SUCCEEDED", lastError: "superseded" },
    });

    const jobKeys: string[] = [];
    if (estimate) {
      const sent = estimate.sentAt !== null || estimate.delivery?.status === "ACCEPTED";
      if (sent) {
        await transaction.holdedDocument.update({
          where: { id: estimate.id },
          data: { sentAt: null },
        });
        await transaction.documentDelivery.updateMany({
          where: { holdedDocumentId: estimate.id },
          data: { status: "PREPARED", attemptedAt: null, acceptedAt: null, lastFailureCode: null },
        });
      }
      const key = stayChangeJobKey(bookingRequestId, change.id);
      await enqueueJob(
        {
          kind: STAY_CHANGE_JOB_KIND,
          idempotencyKey: key,
          payload: { bookingRequestId, send: sent },
        },
        transaction,
      );
      jobKeys.push(key);
    }
    if (booking.googleCalendarEvent?.status === "CREATED") {
      const key = googleCalendarBookingUpdateJobKey(bookingRequestId, change.id);
      await enqueueJob(
        {
          kind: GOOGLE_CALENDAR_BOOKING_UPDATE_JOB_KIND,
          idempotencyKey: key,
          payload: { bookingRequestId },
        },
        transaction,
      );
      jobKeys.push(key);
    }
    return { changed: true, jobKeys };
  });

  if (outcome.changed) {
    logger.info(
      { event: "booking_stay_changed", bookingRequestId, actorUserId },
      "booking stay updated",
    );
  }
  return outcome;
}

const stayJobPayloadSchema = z
  .object({
    bookingRequestId: z.string().min(1).max(191),
    send: z.boolean(),
  })
  .strict();

/** Rewrites the linked estimate for the booking's current stay and resends it if it had been sent. */
export async function runStayChangeJob(
  job: OutboxJob,
  overrides: { client?: HoldedClient; config?: HoldedConfig } = {},
): Promise<void> {
  const { bookingRequestId, send } = stayJobPayloadSchema.parse(job.payload);
  try {
    await updateEstimateForStay(bookingRequestId, send, overrides);
  } catch (error) {
    const failureCode = operationFailureCode(error);
    // A failed delivery preparation has already been recorded as such.
    if (!(error instanceof QuoteDeliveryPreparationError)) {
      await recordBookingOperation(bookingRequestId, "QUOTE_FAILED", failureCode);
    }
    logger.warn(
      { event: "booking_stay_estimate_failed", jobId: job.id, failureCode },
      "estimate update failed",
    );
    throw error;
  }
}

async function updateEstimateForStay(
  bookingRequestId: string,
  send: boolean,
  overrides: { client?: HoldedClient; config?: HoldedConfig },
): Promise<void> {
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    include: { customer: true, documents: { where: { type: "ESTIMATE" } } },
  });
  const estimate = booking?.documents[0];
  if (!booking || !estimate || !STAY_EDITABLE_STATES.includes(booking.state)) return;

  const resolved = overrides.config
    ? { config: overrides.config, secret: "" }
    : await resolveIntegration("HOLDED");
  const config = resolved.config;
  const client =
    overrides.client ?? createHoldedClient(resolved.secret, undefined, "booking.quoting");

  if (!booking.customer.holdedContactId) {
    throw new StayRateError("stay_rate_estimate_unverified");
  }
  const frozen = rateForEstimate(
    booking.stayRate === null ? null : requireStayRate(booking.stayRate),
    estimate.holdedId,
  );
  const { remote, kept, match } = await readEstimateStay(
    client,
    config,
    estimate.holdedId,
    booking.customer.holdedContactId,
    booking.customer.negotiatedServiceId,
    frozen,
  );
  if (frozen && frozen.taxIncluded !== remote.taxIncluded) {
    throw new StayRateError("stay_rate_estimate_unverified");
  }
  const { quote, stayLine, description } = await priceStay(
    booking,
    {
      line: frozen ? stayRateLine(frozen) : match.line,
      taxIncluded: remote.taxIncluded,
      otherLinesCents: kept.reduce((sum, entry) => sum + (entry === match ? 0 : entry.total), 0),
    },
    client,
    config,
  );

  const keepAdvance =
    ADVANCE_SETTLED_STATES.includes(booking.state) &&
    booking.advanceCents !== null &&
    booking.depositCents !== null;
  const advanceCents = keepAdvance ? booking.advanceCents! : quote.advanceCents;
  const depositCents = keepAdvance ? booking.depositCents! : quote.depositCents;
  const notes = quoteNotes({
    startDate: booking.startDate,
    endDate: booking.endDate,
    headcount: booking.headcount,
    nights: quote.nights,
    advanceCents,
    depositCents,
    amountToConfirmCents: advanceCents + depositCents,
  });

  await client.updateEstimate(estimate.holdedId, {
    description,
    notes,
    taxIncluded: remote.taxIncluded,
    items: kept.map((entry) => (entry === match ? stayLine : entry.line)),
  });
  const updated = await client.getEstimate(estimate.holdedId, { fresh: true });
  if (
    !updated ||
    updated.id !== estimate.holdedId ||
    updated.contactId !== remote.contactId ||
    updated.totalCents !== quote.stayTotalCents
  ) {
    throw new StayRateError("stay_rate_estimate_unverified");
  }
  if (updated.draft === true || updated.status?.trim().toLowerCase() === "draft") {
    await client.approveEstimate(estimate.holdedId);
    await recordBookingOperation(bookingRequestId, "ESTIMATE_APPROVED");
  }

  await db.$transaction([
    db.holdedDocument.update({
      where: { id: estimate.id },
      data: { totalCents: quote.stayTotalCents },
    }),
    db.bookingRequest.update({
      where: { id: bookingRequestId },
      data: {
        billableUnits: quote.units,
        unitPriceCents: quote.unitPriceCents,
        ...(keepAdvance ? {} : { advanceCents, depositCents }),
      },
    }),
  ]);
  await recordBookingOperation(bookingRequestId, "ESTIMATE_UPDATED");

  if (send) {
    const delivered = await prepareAndDeliverEstimate(
      bookingRequestId,
      estimate.id,
      client,
      config,
    );
    // The customer gets the full payment window from the corrected estimate.
    if (delivered === "accepted" && booking.state === "AWAITING_PAYMENT") {
      await db.bookingRequest.updateMany({
        where: { id: bookingRequestId, state: "AWAITING_PAYMENT" },
        data: { paymentDueAt: paymentDeadlineFrom(new Date()) },
      });
    }
  }
  logger.info(
    { event: "booking_stay_estimate_updated", bookingRequestId, units: quote.units, resent: send },
    "estimate updated for the new stay",
  );
}

export type StaySyncResult = "synced" | "estimate_failed" | "delivery_unknown" | "calendar_failed";

/** Runs a stay change's jobs now; a failure stays visible on the booking for a retry. */
export async function processStayChangeNow(
  bookingRequestId: string,
  jobKeys: string[],
): Promise<StaySyncResult> {
  let result: StaySyncResult = "synced";
  for (const key of jobKeys) {
    const estimateJob = key.startsWith(`${STAY_CHANGE_JOB_KIND}:`);
    try {
      await runJobNow(
        key,
        estimateJob ? (job) => runStayChangeJob(job) : runGoogleCalendarBookingUpdateJob,
      );
    } catch {
      if (result === "synced") result = estimateJob ? "estimate_failed" : "calendar_failed";
    }
  }
  const uncertain = await db.holdedDocument.findFirst({
    where: {
      bookingRequestId,
      type: "ESTIMATE",
      delivery: { status: { in: ["UNKNOWN", "IN_FLIGHT"] } },
    },
    select: { id: true },
  });
  return uncertain && result === "synced" ? "delivery_unknown" : result;
}

export async function hasFailedStaySync(
  bookingRequestId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const failed = await db.integrationJob.findFirst({
    where: { AND: [{ OR: stayJobsOf(bookingRequestId) }, { OR: unfinishedStayJobs(now) }] },
    select: { id: true },
  });
  return failed !== null;
}

/** Reopens and reruns the failed or abandoned jobs of the latest stay change. */
export async function retryStayChangeSync(
  bookingRequestId: string,
  now: Date = new Date(),
): Promise<StaySyncResult | null> {
  const failed = await db.integrationJob.findMany({
    where: { AND: [{ OR: stayJobsOf(bookingRequestId) }, { OR: unfinishedStayJobs(now) }] },
    orderBy: { createdAt: "asc" },
    select: { idempotencyKey: true, kind: true },
  });
  if (failed.length === 0) return null;
  const ordered = failed.toSorted(
    (first, second) =>
      Number(first.kind !== STAY_CHANGE_JOB_KIND) - Number(second.kind !== STAY_CHANGE_JOB_KIND),
  );
  for (const job of ordered) await reopenJob(job.idempotencyKey);
  return processStayChangeNow(
    bookingRequestId,
    ordered.map((job) => job.idempotencyKey),
  );
}
