import "server-only";

import { db } from "@/lib/db";
import { notReconciledInHolded } from "@/modules/banking/services/payment-matching";
import { madridDate } from "@/modules/calendar/dates";

export async function getConsoleDashboard() {
  const today = madridDate(new Date());
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const horizon = new Date(todayDate.getTime() + 14 * 86_400_000);

  const [review, awaitingPayment, unreconciled, calendarMissing, arrivals] = await Promise.all([
    db.bookingRequest.count({ where: { state: "IN_REVIEW" } }),
    db.bookingRequest.count({ where: { state: "AWAITING_PAYMENT" } }),
    db.bankMovement.count({
      where: {
        direction: "INCOME",
        currency: "EUR",
        payment: null,
        paymentOperation: null,
        finalPaymentOperation: null,
        ...notReconciledInHolded,
      },
    }),
    db.bookingRequest.count({
      where: {
        state: "CONFIRMED",
        calendarLink: { is: null },
        googleCalendarEvent: { is: null },
      },
    }),
    db.bookingRequest.findMany({
      where: {
        state: { in: ["CONFIRMED", "REVIEWING_STAY", "AWAITING_FINAL_PAYMENT"] },
        startDate: { gte: todayDate, lte: horizon },
      },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
      take: 5,
      select: {
        id: true,
        startDate: true,
        endDate: true,
        headcount: true,
        customer: { select: { name: true } },
      },
    }),
  ]);

  return {
    today,
    counts: { review, awaitingPayment, unreconciled, calendarMissing },
    arrivals: arrivals.map((booking) => ({
      id: booking.id,
      customerName: booking.customer.name,
      startDate: booking.startDate,
      endDate: booking.endDate,
      headcount: booking.headcount,
    })),
  };
}
