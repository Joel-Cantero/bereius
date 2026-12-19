"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import {
  ConfirmationMailResendError,
  resendBookingConfirmationMail,
} from "@/modules/booking/services/mail";

export type ConfirmationMailActionState =
  | { status: "idle" }
  | { status: "done" }
  | {
      status: "error";
      reason:
        | "unauthenticated"
        | "forbidden"
        | "invalid"
        | "state_changed"
        | "send_failed"
        | "unknown";
    };

const schema = z.object({ bookingRequestId: z.string().trim().min(1).max(191) }).strict();

export async function resendConfirmationMailAction(
  _previous: ConfirmationMailActionState,
  formData: FormData,
): Promise<ConfirmationMailActionState> {
  try {
    await requireBookingActor();
    const parsed = schema.safeParse({ bookingRequestId: formData.get("bookingRequestId") });
    if (!parsed.success) return { status: "error", reason: "invalid" };
    const sent = await resendBookingConfirmationMail(parsed.data.bookingRequestId);
    revalidatePath("/[locale]/(console)/bookings/[id]", "page");
    return sent ? { status: "done" } : { status: "error", reason: "send_failed" };
  } catch (error) {
    const reason =
      error instanceof AuthorizationError
        ? error.code
        : error instanceof ConfirmationMailResendError
          ? error.code
          : "unknown";
    logger.warn(
      { event: "booking_confirmation_mail_resend_failed", reason },
      "confirmation mail resend refused",
    );
    return { status: "error", reason };
  }
}
