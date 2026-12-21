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
import { MAX_FINAL_UNITS } from "@/modules/booking/services/pricing";
import { QuotingError } from "@/modules/booking/services/quoting";

const reviewSchema = z.object({ bookingRequestId: z.string().trim().min(1).max(120) });

const contractSchema = reviewSchema.extend({
  units: z.coerce.number().int().min(1).max(MAX_FINAL_UNITS),
  creditDeposit: z.enum(["on"]).optional(),
  revision: z.string().regex(/^[a-f0-9]{64}$/u),
  tariffSku: z
    .string()
    .regex(/^(?:pc|dc)(?:30|40|60|80)$/u)
    .optional(),
  replacementIndex: z.coerce.number().int().nonnegative().optional(),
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
      units: formData.get("units"),
      creditDeposit: formData.get("creditDeposit") ?? undefined,
      revision: formData.get("revision"),
      tariffSku: formData.get("tariffSku") || undefined,
      replacementIndex: formData.get("replacementIndex") || undefined,
    });
    await sendFinalContract({
      bookingRequestId: input.bookingRequestId,
      actorUserId: actor.userId,
      units: input.units,
      creditDeposit: input.creditDeposit === "on",
      revision: input.revision,
      tariffSku: input.tariffSku,
      replacementIndex: input.replacementIndex,
    });
  } catch (error) {
    const reason = errorReason(error);
    logger.warn(
      {
        event: "booking_final_contract_failed",
        reason,
        detail: error instanceof FinalSettlementError ? error.detail : undefined,
      },
      "final contract not sent",
    );
    revalidateBooking();
    return { status: "error", reason };
  }
  revalidateBooking();
  return { status: "done" };
}
