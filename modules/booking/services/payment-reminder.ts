import "server-only";

import { db } from "@/lib/db";
import { nextPaymentReminderAt } from "@/modules/booking/payment-reminder";
import {
  type PaymentReminderDetails,
  paymentReminderMail,
  sendBookingMail,
} from "@/modules/booking/services/mail";

export class PaymentReminderError extends Error {
  constructor(readonly code: "state_changed" | "too_soon" | "send_failed") {
    super(code);
    this.name = "PaymentReminderError";
  }
}

const reminderBookingSelect = {
  state: true,
  startDate: true,
  endDate: true,
  headcount: true,
  boardType: true,
  advanceCents: true,
  depositCents: true,
  customer: { select: { name: true, email: true } },
  documents: { where: { type: "ESTIMATE" as const }, take: 1, select: { documentNumber: true } },
  payments: { take: 1, select: { id: true } },
  bankPaymentOperation: { select: { id: true } },
};

function isRemindable(booking: {
  state: string;
  payments: unknown[];
  bankPaymentOperation: unknown;
}): boolean {
  return (
    booking.state === "AWAITING_PAYMENT" &&
    booking.payments.length === 0 &&
    !booking.bankPaymentOperation
  );
}

function reminderDetails(booking: {
  startDate: Date;
  endDate: Date;
  headcount: number;
  boardType: PaymentReminderDetails["boardType"];
  advanceCents: number | null;
  depositCents: number | null;
  customer: { name: string };
  documents: Array<{ documentNumber: string | null }>;
}): PaymentReminderDetails {
  return {
    customerName: booking.customer.name,
    startDate: booking.startDate,
    endDate: booking.endDate,
    headcount: booking.headcount,
    boardType: booking.boardType,
    amountCents: (booking.advanceCents ?? 0) + (booking.depositCents ?? 0),
    estimateNumber: booking.documents[0]?.documentNumber ?? null,
  };
}

async function lastReminderSentAt(bookingRequestId: string): Promise<Date | null> {
  const event = await db.bookingOperationEvent.findFirst({
    where: { bookingRequestId, type: "PAYMENT_REMINDER_SENT", failureCode: null },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return event?.createdAt ?? null;
}

export interface PaymentReminderView {
  to: string;
  subject: string;
  text: string;
  lastSentAt: Date | null;
  nextAllowedAt: Date | null;
}

/** The reminder exactly as it would be sent now, or null when none applies. */
export async function getPaymentReminderView(
  bookingRequestId: string,
): Promise<PaymentReminderView | null> {
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    select: reminderBookingSelect,
  });
  if (!booking || !isRemindable(booking)) return null;
  const lastSentAt = await lastReminderSentAt(bookingRequestId);
  const mail = paymentReminderMail(reminderDetails(booking));
  return {
    to: booking.customer.email,
    subject: mail.subject,
    text: mail.text,
    lastSentAt,
    nextAllowedAt: nextPaymentReminderAt(lastSentAt, new Date()),
  };
}

/**
 * Sends the customer an advance payment reminder, at most once a day. The
 * event is recorded under the booking's row lock, so two operators cannot both
 * send one; a failed delivery is marked on it and does not count.
 */
export async function sendPaymentReminder(
  bookingRequestId: string,
  actorUserId: string,
): Promise<void> {
  const { eventId, payload } = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${bookingRequestId} FOR UPDATE`;
    const booking = await tx.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      select: reminderBookingSelect,
    });
    if (!booking || !isRemindable(booking)) throw new PaymentReminderError("state_changed");

    const last = await tx.bookingOperationEvent.findFirst({
      where: { bookingRequestId, type: "PAYMENT_REMINDER_SENT", failureCode: null },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (nextPaymentReminderAt(last?.createdAt ?? null, new Date())) {
      throw new PaymentReminderError("too_soon");
    }

    const event = await tx.bookingOperationEvent.create({
      data: { bookingRequestId, actorUserId, type: "PAYMENT_REMINDER_SENT" },
      select: { id: true },
    });
    return {
      eventId: event.id,
      payload: { to: booking.customer.email, ...paymentReminderMail(reminderDetails(booking)) },
    };
  });

  const sent = await sendBookingMail(`payment-reminder:${bookingRequestId}:${eventId}`, payload);
  if (!sent) {
    await db.bookingOperationEvent.update({
      where: { id: eventId },
      data: { failureCode: "send_failed" },
    });
    throw new PaymentReminderError("send_failed");
  }
}
