"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { logger } from "@/lib/logger";
import type { DecisionActionState } from "@/modules/booking/actions/decisions";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import {
  FinalSettlementError,
  sendFinalContract,
  startStayReview,
} from "@/modules/booking/services/final-settlement";
import { BookingTransitionError } from "@/modules/booking/services/lifecycle";
import { QuotingError } from "@/modules/booking/services/quoting";

const reviewSchema = z.object({ bookingRequestId: z.string().trim().min(1).max(120) });

const contractSchema = reviewSchema.extend({
  finalHeadcount: z.coerce.number().int().min(1).max(10_000),
  creditDeposit: z.enum(["on"]).optional(),
  agreedUnitPrice: z
    .string()
    .trim()
    .regex(/^\d{1,6}([.,]\d{1,2})?$/)
    .transform((value) => Math.round(Number(value.replace(",", ".")) * 100))
    .pipe(z.number().int().min(1))
    .optional(),
});

function errorReason(error: unknown): Extract<DecisionActionState, { status: "error" }>["reason"] {
  if (error instanceof AuthorizationError) return error.code;
  if (error instanceof z.ZodError) return "invalid";
  if (error instanceof BookingTransitionError) return "state_changed";
  if (error instanceof QuotingError) return "final_incomplete_configuration";
  if (error instanceof FinalSettlementError) {
    return error.code === "unknown_booking" || error.code === "wrong_state"
      ? "state_changed"
      : `final_${error.code}`;
  }
  return "unknown";
}

function revalidateBooking() {
  revalidatePath("/[locale]/(console)/bookings", "page");
  revalidatePath("/[locale]/(console)/bookings/[id]", "page");
}

export async function startStayReviewAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const { bookingRequestId } = reviewSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
    });
    await startStayReview({ bookingRequestId, actorUserId: actor.userId });
  } catch (error) {
    const reason = errorReason(error);
    logger.warn({ event: "booking_stay_review_failed", reason }, "stay review refused");
    return { status: "error", reason };
  }
  revalidateBooking();
  return { status: "done" };
}

export async function sendFinalContractAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor();
    const input = contractSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
      finalHeadcount: formData.get("finalHeadcount"),
      creditDeposit: formData.get("creditDeposit") ?? undefined,
      agreedUnitPrice: formData.get("agreedUnitPrice") ?? undefined,
    });
    await sendFinalContract({
      bookingRequestId: input.bookingRequestId,
      actorUserId: actor.userId,
      finalHeadcount: input.finalHeadcount,
      creditDeposit: input.creditDeposit === "on",
      agreedUnitPriceCents: input.agreedUnitPrice,
    });
  } catch (error) {
    const reason = errorReason(error);
    logger.warn({ event: "booking_final_contract_failed", reason }, "final contract not sent");
    revalidateBooking();
    return { status: "error", reason };
  }
  revalidateBooking();
  return { status: "done" };
}
