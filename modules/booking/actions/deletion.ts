"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { z } from "zod";

import { redirect } from "@/i18n/navigation";
import { logger } from "@/lib/logger";
import type { DecisionActionState } from "@/modules/booking/actions/decisions";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import { BookingDeletionError, deleteBooking } from "@/modules/booking/services/deletion";

const deletionSchema = z.object({ bookingRequestId: z.string().trim().min(1).max(120) });

export async function deleteBookingAction(
  _previous: DecisionActionState,
  formData: FormData,
): Promise<DecisionActionState> {
  try {
    const actor = await requireBookingActor("ADMINISTRATOR");
    const { bookingRequestId } = deletionSchema.parse({
      bookingRequestId: formData.get("bookingRequestId"),
    });
    await deleteBooking(bookingRequestId);
    logger.info(
      { event: "booking_deleted", bookingRequestId, actorUserId: actor.userId },
      "booking deleted",
    );
  } catch (error) {
    const reason =
      error instanceof AuthorizationError
        ? error.code
        : error instanceof BookingDeletionError
          ? error.code === "money"
            ? "delete_has_money"
            : error.code === "busy"
              ? "delete_busy"
              : "state_changed"
          : error instanceof z.ZodError
            ? "invalid"
            : "unknown";
    logger.warn({ event: "booking_delete_failed", reason }, "booking deletion refused");
    return { status: "error", reason };
  }

  revalidatePath("/[locale]/(console)/bookings", "page");
  redirect({ href: "/bookings", locale: await getLocale() });
  return { status: "done" };
}
