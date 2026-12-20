import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { bookingDeletionRefusal, type BookingDeletionRefusal } from "@/modules/booking/deletion";

export class BookingDeletionError extends Error {
  constructor(readonly code: "unknown_booking" | BookingDeletionRefusal) {
    super(code);
    this.name = "BookingDeletionError";
  }
}

/** Integration job keys embed the booking id as a `:`-separated segment. */
function bookingJobsWhere(bookingRequestId: string): Prisma.IntegrationJobWhereInput {
  return {
    OR: [
      { idempotencyKey: { endsWith: `:${bookingRequestId}` } },
      { idempotencyKey: { contains: `:${bookingRequestId}:` } },
    ],
  };
}

/**
 * Permanently deletes a closed booking with no financial records.
 *
 * The row lock serializes this with state transitions, so eligibility cannot
 * change between the check and the delete. Dependent records cascade; the
 * customer is kept because it may own other bookings.
 */
export async function deleteBooking(bookingRequestId: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${bookingRequestId} FOR UPDATE`;
    const booking = await tx.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      select: {
        state: true,
        bankPaymentOperation: { select: { id: true } },
        googleCalendarEvent: { select: { status: true } },
        _count: {
          select: {
            payments: true,
            bankReconciliationProposals: true,
            documentIssuances: { where: { type: { not: "ESTIMATE" } } },
            documents: { where: { type: { not: "ESTIMATE" } } },
          },
        },
      },
    });
    if (!booking) throw new BookingDeletionError("unknown_booking");

    const jobs = bookingJobsWhere(bookingRequestId);
    const activeJobCount = await tx.integrationJob.count({
      where: { AND: [jobs, { status: { in: ["PENDING", "CLAIMED"] } }] },
    });

    const refusal = bookingDeletionRefusal({
      state: booking.state,
      paymentCount: booking._count.payments,
      hasBankPaymentOperation: booking.bankPaymentOperation !== null,
      reconciliationProposalCount: booking._count.bankReconciliationProposals,
      invoiceIssuanceCount: booking._count.documentIssuances,
      nonEstimateDocumentCount: booking._count.documents,
      googleCalendarEventStatus: booking.googleCalendarEvent?.status ?? null,
      activeJobCount,
    });
    if (refusal) throw new BookingDeletionError(refusal);

    await tx.integrationJob.deleteMany({ where: jobs });
    await tx.bookingRequest.delete({ where: { id: bookingRequestId } });
  });
}
