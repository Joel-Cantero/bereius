"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { logger } from "@/lib/logger";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import {
  PaymentReminderError,
  sendPaymentReminder,
} from "@/modules/booking/services/payment-reminder";

export type PaymentReminderActionState =
  | { status: "idle" }
  | { status: "done" }
  | {
      status: "error";
      reason:
        | "unauthenticated"
        | "forbidden"
        | "invalid"
        | "state_changed"
        | "too_soon"
        | "send_failed"
        | "unknown";
    };

const schema = z.object({ bookingRequestId: z.string().trim().min(1).max(191) }).strict();

export async function sendPaymentReminderAction(
  _previous: PaymentReminderActionState,
  formData: FormData,
): Promise<PaymentReminderActionState> {
  try {
    const actor = await requireBookingActor();
    const parsed = schema.safeParse({ bookingRequestId: formData.get("bookingRequestId") });
    if (!parsed.success) return { status: "error", reason: "invalid" };
    try {
      await sendPaymentReminder(parsed.data.bookingRequestId, actor.userId);
    } finally {
      revalidatePath("/[locale]/(console)/bookings/[id]", "page");
    }
    return { status: "done" };
  } catch (error) {
    const reason =
      error instanceof AuthorizationError || error instanceof PaymentReminderError
        ? error.code
        : "unknown";
    logger.warn({ event: "booking_payment_reminder_failed", reason }, "payment reminder refused");
    return { status: "error", reason };
  }
}
