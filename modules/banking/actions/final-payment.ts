"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { BankingAuthorizationError, requireBankingActor } from "@/modules/banking/authorization";
import { bookingPaymentCandidateActionInputSchema } from "@/modules/banking/schema";
import {
  beginFinalPayment,
  processFinalPaymentNow,
  resumeFinalPayment,
  type FinalPaymentOutcome,
} from "@/modules/banking/services/final-payment-operation";
import { ReconciliationError } from "@/modules/banking/services/reconciliation-error";
import type { ReconciliationActionState } from "@/modules/banking/types";

function errorState(error: unknown): ReconciliationActionState {
  if (error instanceof BankingAuthorizationError || error instanceof ReconciliationError) {
    return { status: "error", reason: error.code };
  }
  return { status: "error", reason: "unknown" };
}

function outcomeState(
  bookingRequestId: string,
  outcome: FinalPaymentOutcome,
): ReconciliationActionState {
  revalidatePath("/bank-movements");
  revalidatePath("/[locale]/(console)/bookings", "page");
  revalidatePath("/[locale]/(console)/bookings/[id]", "page");
  return outcome === "completed"
    ? { status: "confirmed", bookingRequestId }
    : { status: "error", reason: outcome };
}

export async function confirmFinalPaymentCandidateAction(
  _previous: ReconciliationActionState,
  formData: FormData,
): Promise<ReconciliationActionState> {
  void _previous;
  try {
    const actor = await requireBankingActor();
    const parsed = bookingPaymentCandidateActionInputSchema.safeParse({
      bookingRequestId: formData.get("bookingRequestId"),
      movementId: formData.get("movementId"),
    });
    if (!parsed.success) return { status: "error", reason: "invalid" };

    const result = await beginFinalPayment({ ...parsed.data, actorUserId: actor.userId });
    return outcomeState(result.bookingRequestId, await processFinalPaymentNow(result.operationId));
  } catch (error) {
    const state = errorState(error);
    logger.warn(
      {
        event: "final_payment_confirm_action_failed",
        reason: state.status === "error" ? state.reason : "unknown",
      },
      "final payment confirmation refused",
    );
    return state;
  }
}

export async function resumeFinalPaymentAction(
  _previous: ReconciliationActionState,
  formData: FormData,
): Promise<ReconciliationActionState> {
  void _previous;
  try {
    await requireBankingActor();
    const parsed = z
      .object({ bookingRequestId: z.string().min(1).max(191) })
      .safeParse({ bookingRequestId: formData.get("bookingRequestId") });
    if (!parsed.success) return { status: "error", reason: "invalid" };

    return outcomeState(
      parsed.data.bookingRequestId,
      await resumeFinalPayment(parsed.data.bookingRequestId),
    );
  } catch (error) {
    const state = errorState(error);
    logger.warn(
      {
        event: "final_payment_resume_action_failed",
        reason: state.status === "error" ? state.reason : "unknown",
      },
      "final payment resume refused",
    );
    return state;
  }
}
