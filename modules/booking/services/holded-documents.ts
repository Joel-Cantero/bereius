import "server-only";

import { db } from "@/lib/db";
import { createHoldedClient } from "@/lib/holded/client";
import { ContactSyncError } from "@/modules/booking/services/contact-sync";
import { resolveIntegration } from "@/modules/booking/services/settings";

export interface UnlinkedHoldedDocument {
  holdedId: string;
  type: "estimate" | "invoice";
  number: string | null;
  date: string | null;
  totalCents: number | null;
  draft: boolean;
}

export interface HoldedDocumentLookup {
  documents: UnlinkedHoldedDocument[];
  /** Linked invoices whose missing Holded number this lookup filled in. */
  numbersUpdated: number;
}

function sortableDate(value: string | null): number {
  if (!value) return 0;
  // Holded list endpoints return UNIX seconds; detail endpoints return ISO dates.
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric * 1000 : Date.parse(value) || 0;
}

function calendarDate(value: string | null): string | null {
  const time = sortableDate(value);
  return time ? new Date(time).toISOString().slice(0, 10) : value;
}

/**
 * Lists the customer's Holded estimates and invoices that no booking records,
 * on the operator's request, and fills in numbers Holded assigned to this
 * booking's invoices after they were recorded.
 */
export async function lookupHoldedDocuments(
  bookingRequestId: string,
): Promise<HoldedDocumentLookup> {
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    select: {
      customer: { select: { holdedContactId: true, taxId: true } },
      documents: { select: { id: true, holdedId: true, documentNumber: true } },
    },
  });
  if (!booking) throw new ContactSyncError("unknown_booking");

  const { secret } = await resolveIntegration("HOLDED");
  const client = createHoldedClient(secret, undefined, "booking.contacts");
  const contactId =
    booking.customer.holdedContactId ??
    (await client.findContactByTaxId(booking.customer.taxId))?.id;
  if (!contactId) throw new ContactSyncError("not_in_holded");

  const [estimates, invoices] = await Promise.all([
    client.listEstimatesByContact(contactId, { fresh: true }),
    client.listInvoicesByContact(contactId, { fresh: true }),
  ]);
  const remote = [
    ...estimates.map((item) => ({ ...item, type: "estimate" as const })),
    ...invoices.map((item) => ({ ...item, type: "invoice" as const })),
  ];

  let numbersUpdated = 0;
  for (const document of booking.documents) {
    if (document.documentNumber) continue;
    const number = remote.find((item) => item.id === document.holdedId)?.number;
    if (!number) continue;
    const updated = await db.holdedDocument.updateMany({
      where: { id: document.id, documentNumber: null },
      data: { documentNumber: number },
    });
    numbersUpdated += updated.count;
  }

  const linked = new Set(
    (
      await db.holdedDocument.findMany({
        where: { holdedId: { in: remote.map((item) => item.id) } },
        select: { holdedId: true },
      })
    ).map((document) => document.holdedId),
  );

  return {
    numbersUpdated,
    documents: remote
      .filter((item) => !linked.has(item.id))
      .sort((a, b) => sortableDate(b.date) - sortableDate(a.date))
      .map((item) => ({
        holdedId: item.id,
        type: item.type,
        number: item.number,
        date: calendarDate(item.date),
        totalCents: item.totalCents,
        draft: item.draft !== false,
      })),
  };
}
