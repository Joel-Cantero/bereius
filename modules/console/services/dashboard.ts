import "server-only";

import { db } from "@/lib/db";
import {
  listBookingPaymentCandidates,
  listFinalPaymentCandidates,
} from "@/modules/banking/services/queries";
import { madridDate } from "@/modules/calendar/dates";

const DASHBOARD_SUGGESTION_LIMIT = 10;

/** Each booking awaiting a payment contributes its best-matching bank movement, if any. */
export async function getConsoleDashboard() {
  const today = madridDate(new Date());
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const horizon = new Date(todayDate.getTime() + 14 * 86_400_000);

  const [review, awaitingPayment, pending, arrivals] = await Promise.all([
    db.bookingRequest.count({ where: { state: "IN_REVIEW" } }),
    db.bookingRequest.count({ where: { state: "AWAITING_PAYMENT" } }),
    db.bookingRequest.findMany({
      where: { state: { in: ["AWAITING_PAYMENT", "AWAITING_FINAL_PAYMENT"] } },
      orderBy: [{ startDate: "asc" }, { id: "asc" }],
      select: {
        id: true,
        state: true,
        startDate: true,
        endDate: true,
        customer: { select: { name: true } },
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

  const suggestions = (
    await Promise.all(
      pending.map(async (booking) => {
        const final = booking.state === "AWAITING_FINAL_PAYMENT";
        const [candidate] = await (final
          ? listFinalPaymentCandidates(booking.id)
          : listBookingPaymentCandidates(booking.id));
        return candidate
          ? {
              bookingRequestId: booking.id,
              customerName: booking.customer.name,
              startDate: booking.startDate,
              endDate: booking.endDate,
              kind: final ? ("final" as const) : ("advance" as const),
              candidate,
            }
          : null;
      }),
    )
  )
    .filter((suggestion) => suggestion !== null)
    .sort(
      (left, right) =>
        Number(right.candidate.estimateReferenceFound) -
          Number(left.candidate.estimateReferenceFound) ||
        right.candidate.bookingDate.localeCompare(left.candidate.bookingDate),
    );

  return {
    today,
    counts: { review, awaitingPayment },
    suggestions: suggestions.slice(0, DASHBOARD_SUGGESTION_LIMIT),
    suggestionTotal: suggestions.length,
    arrivals: arrivals.map((booking) => ({
      id: booking.id,
      customerName: booking.customer.name,
      startDate: booking.startDate,
      endDate: booking.endDate,
      headcount: booking.headcount,
    })),
  };
}
