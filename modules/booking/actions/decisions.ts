"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import {
  approveBooking,
  cancelBooking,
  PaymentError,
  recordPayment,
  rejectBooking,
  updateAdvance,
} from "@/modules/booking/services/decisions";
import { BookingTransitionError } from "@/modules/booking/services/lifecycle";
import {
  processQuoteNow,
  QuoteProcessingError,
  QuoteResendError,
} from "@/modules/booking/services/quoting";
import {
  processStayChangeNow,
  retryStayChangeSync,
  StayChangeError,
  updateBookingStay,
  type StaySyncResult,
} from "@/modules/booking/services/stay-change";
import { confirmStayRate, StayRateError } from "@/modules/booking/services/stay-rate";
import { GoogleCalendarError } from "@/modules/calendar/services/google-calendar";

export type DecisionActionState =
  | { status: "idle" }
  | { status: "done" }
  | {
      status: "error";
      reason:
        | "unauthenticated"
        | "forbidden"
        | "invalid"
        | "state_changed"
        | "reason_required"
        | "amount_mismatch"
        | "quote_busy"
        | "quote_delivery_unknown"
        | "quote_processing_failed"
        | "calendar_sync"
        | "stay_busy"
        | "stay_calendar_failed"
        | StayRateError["code"]
        | "delete_has_money"
        | "delete_busy"
        | "final_busy"
        | "final_missing_terms"
        | "final_invalid_units"
        | "final_terms_changed"
        | "final_holded_unavailable"
        | "final_no_balance"
        | "final_estimate_unverified"
        | "final_estimate_rejected"
        | "final_incomplete_configuration"
        | "final_delivery_failed"
        | "final_delivery_unknown"
        | "unknown";
    };

export type StayActionState =
  | DecisionActionState
  | {
      status: "invalid_stay";
      fields: ("startDate" | "endDate" | "headcount")[];
    }
  | {
      /** Saving needs confirmation: these bookings already hold some of the nights. */
      status: "overlap";
      overlaps: { customerName: string; startDate: string; endDate: string }[];
    }
  | {
      /** The stay was saved, but Holded or Google Calendar did not follow. */
      status: "saved_with_warning";
      warning: Exclude<StaySyncResult, "synced">;
    };

const decisionSchema = z.object({
  bookingRequestId: z.string().min(1),
  reason: z.string().trim().max(500).optional(),
  expectedFrom: z.enum(["IN_REVIEW"]).optional(),
});

const paymentSchema = z.object({
  bookingRequestId: z.string().min(1),
  // Entered in euros; converted to cents here so no float reaches the domain.
  amount: z.coerce.number().positive().max(1_000_000),
  receivedAt: z.coerce.date(),
  reference: z.string().trim().max(140).optional(),
});

const advanceSchema = z.object({
  bookingRequestId: z.string().min(1),
  // Entered in euros; converted to cents here so no float reaches the domain.
  advance: z.string().trim().min(1).pipe(z.coerce.number<string>().min(0).max(1_000_000)),
});

const stayContextSchema = z.object({
  bookingRequestId: z.string().trim().min(1).max(120),
  expectedUpdatedAt: z.iso.datetime().transform((value) => new Date(value)),
});
const stayDate = z.iso.date().refine((value) => !value.startsWith("0000-"));
const staySchema = z
  .object({
    startDate: stayDate,
    endDate: stayDate,
    headcount: z
      .string()
      .regex(/^\d{1,5}$/u)
      .pipe(z.coerce.number<string>().int().min(1).max(10_000)),
  })
  .refine(({ startDate, endDate }) => endDate > startDate, { path: ["endDate"] });

function toErrorState(error: unknown): Extract<DecisionActionState, { status: "error" }> {
  if (error instanceof StayRateError) return { status: "error", reason: error.code };
  if (error instanceof AuthorizationError) {
    return { status: "error", reason: error.code };
  }
  if (error instanceof BookingTransitionError) {
    if (error.code === "reason_required") {
      return { status: "error", reason: "reason_required" };
    }
    return { status: "error", reason: "state_changed" };
  }
  if (error instanceof PaymentError) {
    return {
      status: "error",
      reason: error.code === "amount_mismatch" ? "amount_mismatch" : "invalid",
    };
  }
  if (error instanceof GoogleCalendarError) {
    return { status: "error", reason: "calendar_sync" };
  }
  if (error instanceof QuoteProcessingError) {
    return { status: "error", reason: "quote_processing_failed" };
  }
  if (error instanceof QuoteResendError) {
    return {
      status: "error",
      reason:
        error.code === "delivery_unknown"
          ? "quote_delivery_unknown"
          : error.code === "busy"
            ? "quote_busy"
            : "state_changed",
    };
  }
  if (error instanceof StayChangeError) {
    return { status: "error", reason: "stay_busy" };
  }
  if (error instanceof z.ZodError) {
    return { status: "error", reason: "invalid" };
  }
  return { status: "error", reason: "unknown" };
}

export async function confirmStayRateAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const { bookingRequestId, revision } = z
      .object({
        bookingRequestId: z.string().trim().min(1).max(120),
        revision: z.string().regex(/^[a-f0-9]{64}$/u),
      })
      .parse({
        bookingRequestId: formData.get("bookingRequestId"),
        revision: formData.get("revision"),
      });
    await confirmStayRate(bookingRequestId, revision, actor.userId);
    return { status: "done" };
  } catch (error) {
    const state = toErrorState(error);
    logger.warn({ event: "booking_stay_rate_confirmation_failed", reason: state.reason });
    return state;
  } finally {
    refresh();
  }
}

function refresh() {
  revalidatePath("/[locale]/(console)/bookings", "page");
  revalidatePath("/[locale]/(console)/bookings/[id]", "page");
}

export async function updateBookingStayAction(
  bookingRequestId: string,
  expectedUpdatedAt: string,
  _previous: StayActionState,
  formData: FormData,
): Promise<StayActionState> {
  try {
    const actor = await requireBookingActor();
    const context = stayContextSchema.parse({ bookingRequestId, expectedUpdatedAt });
    const stay = staySchema.safeParse({
      startDate: formData.get("startDate"),
      endDate: formData.get("endDate"),
      headcount: formData.get("headcount"),
    });
    if (!stay.success) {
      const { fieldErrors } = z.flattenError(stay.error);
      const fields = (["startDate", "endDate", "headcount"] as const).filter(
        (field) => fieldErrors[field],
      );
      logger.warn(
        { event: "booking_stay_update_failed", reason: "invalid_stay", fields },
        "booking stay update refused",
      );
      return { status: "invalid_stay", fields };
    }

    const outcome = await updateBookingStay({
      ...context,
      actorUserId: actor.userId,
      startDate: new Date(`${stay.data.startDate}T00:00:00.000Z`),
      endDate: new Date(`${stay.data.endDate}T00:00:00.000Z`),
      headcount: stay.data.headcount,
      acknowledgeOverlap: formData.get("acknowledgeOverlap") === "true",
    });
    let sync: StaySyncResult = "synced";
    try {
      sync = await processStayChangeNow(context.bookingRequestId, outcome.jobKeys);
    } finally {
      refresh();
    }
    return sync === "synced" ? { status: "done" } : { status: "saved_with_warning", warning: sync };
  } catch (error) {
    if (error instanceof StayChangeError && error.code === "overlap") {
      return {
        status: "overlap",
        overlaps: error.overlaps.map((other) => ({
          customerName: other.customerName,
          startDate: other.startDate.toISOString().slice(0, 10),
          endDate: other.endDate.toISOString().slice(0, 10),
        })),
      };
    }
    const result = toErrorState(error);
    logger.warn(
      { event: "booking_stay_update_failed", reason: result.reason },
      "booking stay update refused",
    );
    return result;
  }
}

const SYNC_FAILURES: Record<
  Exclude<StaySyncResult, "synced">,
  "quote_processing_failed" | "quote_delivery_unknown" | "stay_calendar_failed"
> = {
  estimate_failed: "quote_processing_failed",
  delivery_unknown: "quote_delivery_unknown",
  calendar_failed: "stay_calendar_failed",
};

export async function retryStaySyncAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    await requireBookingActor();
    const { bookingRequestId } = z
      .object({ bookingRequestId: z.string().trim().min(1).max(120) })
      .parse({ bookingRequestId: formData.get("bookingRequestId") });
    let sync: StaySyncResult | null = null;
    try {
      sync = await retryStayChangeSync(bookingRequestId);
    } finally {
      refresh();
    }
    if (sync === null) return { status: "error", reason: "state_changed" };
    return sync === "synced"
      ? { status: "done" }
      : { status: "error", reason: SYNC_FAILURES[sync] };
  } catch (error) {
    return toErrorState(error);
  }
}

async function approve(formData: FormData, sendQuote: boolean): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const input = decisionSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
      expectedFrom: formData.get("expectedFrom") ?? undefined,
    });

    const job = await approveBooking({ ...input, actorUserId: actor.userId, sendQuote });
    try {
      await processQuoteNow(input.bookingRequestId, job);
    } finally {
      refresh();
    }
    return { status: "done" };
  } catch (error) {
    logger.warn(
      { event: "booking_approve_failed", reason: toErrorState(error).status },
      "booking approval refused",
    );
    return toErrorState(error);
  }
}

export async function approveBookingAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  return approve(formData, true);
}

export async function approveBookingWithoutEmailAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  return approve(formData, false);
}

export async function updateAdvanceAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const input = advanceSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
      advance: formData.get("advance"),
    });

    await updateAdvance({
      bookingRequestId: input.bookingRequestId,
      actorUserId: actor.userId,
      advanceCents: Math.round(input.advance * 100),
    });
    refresh();
    return { status: "done" };
  } catch (error) {
    return toErrorState(error);
  }
}

export async function rejectBookingAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const input = decisionSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
      reason: formData.get("reason") ?? undefined,
      expectedFrom: formData.get("expectedFrom") ?? undefined,
    });

    await rejectBooking({ ...input, actorUserId: actor.userId });
    refresh();
    return { status: "done" };
  } catch (error) {
    return toErrorState(error);
  }
}

export async function cancelBookingAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const input = decisionSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
      reason: formData.get("reason") ?? undefined,
    });

    await cancelBooking({ ...input, actorUserId: actor.userId });
    refresh();
    return { status: "done" };
  } catch (error) {
    return toErrorState(error);
  }
}

export async function recordPaymentAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const input = paymentSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
      amount: formData.get("amount"),
      receivedAt: formData.get("receivedAt"),
      reference: formData.get("reference") ?? undefined,
    });

    await recordPayment({
      bookingRequestId: input.bookingRequestId,
      actorUserId: actor.userId,
      amountCents: Math.round(input.amount * 100),
      receivedAt: input.receivedAt,
      reference: input.reference ?? null,
    });

    refresh();
    return { status: "done" };
  } catch (error) {
    return toErrorState(error);
  }
}
