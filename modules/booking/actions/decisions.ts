"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { logger } from "@/lib/logger";
import {
  AuthorizationError,
  requireBookingActor,
} from "@/modules/booking/authorization";
import {
  approveBooking,
  cancelBooking,
  PaymentError,
  recordPayment,
  rejectBooking,
  updateAdvance,
  updateBookingStay,
} from "@/modules/booking/services/decisions";
import { BookingTransitionError } from "@/modules/booking/services/lifecycle";
import { processQuoteNow, QuoteProcessingError, QuoteResendError } from "@/modules/booking/services/quoting";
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
        | "unknown";
    };

export type StayActionState = DecisionActionState | {
  status: "invalid_stay";
  fields: ("startDate" | "endDate" | "headcount")[];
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
const staySchema = z.object({
  startDate: stayDate,
  endDate: stayDate,
  headcount: z.string().regex(/^\d{1,5}$/u).pipe(z.coerce.number<string>().int().min(1).max(10_000)),
}).refine(({ startDate, endDate }) => endDate > startDate, { path: ["endDate"] });

function toErrorState(error: unknown): Extract<DecisionActionState, { status: "error" }> {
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
    return { status: "error", reason: error.code === "delivery_unknown" ? "quote_delivery_unknown"
      : error.code === "busy" ? "quote_busy" : "state_changed" };
  }
  if (error instanceof z.ZodError) {
    return { status: "error", reason: "invalid" };
  }
  return { status: "error", reason: "unknown" };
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
      const fields = (["startDate", "endDate", "headcount"] as const).filter((field) => fieldErrors[field]);
      logger.warn({ event: "booking_stay_update_failed", reason: "invalid_stay", fields }, "booking stay update refused");
      return { status: "invalid_stay", fields };
    }

    await updateBookingStay({
      ...context,
      actorUserId: actor.userId,
      startDate: new Date(`${stay.data.startDate}T00:00:00.000Z`),
      endDate: new Date(`${stay.data.endDate}T00:00:00.000Z`),
      headcount: stay.data.headcount,
    });
    refresh();
    return { status: "done" };
  } catch (error) {
    const result = toErrorState(error);
    logger.warn({ event: "booking_stay_update_failed", reason: result.reason }, "booking stay update refused");
    return result;
  }
}

async function approve(
  formData: FormData,
  sendQuote: boolean,
): Promise<DecisionActionState> {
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
