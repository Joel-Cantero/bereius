import type { BookingState } from "@/generated/prisma/enums";

export type BookingDeletionRefusal = "state" | "money" | "busy";

export interface BookingDeletionSnapshot {
  state: BookingState;
  paymentCount: number;
  hasBankPaymentOperation: boolean;
  reconciliationProposalCount: number;
  /** Invoice issuances; estimate issuances only link the kept Holded estimate. */
  invoiceIssuanceCount: number;
  /** Holded documents other than the estimate, such as invoices. */
  nonEstimateDocumentCount: number;
  /** Null when the booking never had a Google Calendar event. */
  googleCalendarEventStatus: "PENDING" | "CREATED" | "DELETED" | null;
  activeJobCount: number;
}

export const DELETABLE_BOOKING_STATES: readonly BookingState[] = ["REJECTED", "CANCELLED"];

/** Returns why the booking cannot be deleted, or null when it can. */
export function bookingDeletionRefusal(
  booking: BookingDeletionSnapshot,
): BookingDeletionRefusal | null {
  if (!DELETABLE_BOOKING_STATES.includes(booking.state)) return "state";
  if (
    booking.paymentCount > 0 ||
    booking.hasBankPaymentOperation ||
    booking.reconciliationProposalCount > 0 ||
    booking.invoiceIssuanceCount > 0 ||
    booking.nonEstimateDocumentCount > 0
  ) {
    return "money";
  }
  if (
    (booking.googleCalendarEventStatus !== null &&
      booking.googleCalendarEventStatus !== "DELETED") ||
    booking.activeJobCount > 0
  ) {
    return "busy";
  }
  return null;
}
