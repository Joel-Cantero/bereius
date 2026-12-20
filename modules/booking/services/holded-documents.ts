import "server-only";

import { db } from "@/lib/db";
import { createHoldedClient } from "@/lib/holded/client";
import { ContactSyncError } from "@/modules/booking/services/contact-sync";
import { resolveIntegration } from "@/modules/booking/services/settings";

export interface UnlinkedHoldedDocument {
  holdedId: string;
  type: "invoice";
  number: string | null;
  date: string | null;
  totalCents: number | null;
  draft: boolean;
}

export interface HoldedDocumentLookup {
  /** False when the booking has no estimate in bereius, so there is nothing to trace. */
  hasEstimate: boolean;
  documents: UnlinkedHoldedDocument[];
  /** Linked documents whose missing Holded number this lookup filled in. */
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
 * On the operator's request, lists the Holded invoices converted from this
 * booking's estimate that no booking records, and fills in numbers Holded
 * assigned to the booking's documents after they were recorded.
 */
export async function lookupHoldedDocuments(
  bookingRequestId: string,
): Promise<HoldedDocumentLookup> {
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    select: {
      customer: { select: { holdedContactId: true, taxId: true } },
      documents: { select: { id: true, type: true, holdedId: true, documentNumber: true } },
    },
  });
  if (!booking) throw new ContactSyncError("unknown_booking");

  const estimateId = booking.documents.find((document) => document.type === "ESTIMATE")?.holdedId;
  if (!estimateId) return { hasEstimate: false, documents: [], numbersUpdated: 0 };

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

  const fromEstimate = [];
  for (const invoice of invoices) {
    // The list may omit the source; only then is the invoice read individually.
    const source =
      invoice.source === undefined
        ? (await client.getInvoiceEvidence(invoice.id)).source
        : invoice.source && { id: invoice.source.id, doc_type: invoice.source.docType };
    if (source?.id === estimateId && source.doc_type === "estimate") fromEstimate.push(invoice);
  }

  let numbersUpdated = 0;
  const known = [...estimates.filter((item) => item.id === estimateId), ...fromEstimate];
  for (const document of booking.documents) {
    if (document.documentNumber) continue;
    const number = known.find((item) => item.id === document.holdedId)?.number;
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
        where: { holdedId: { in: fromEstimate.map((item) => item.id) } },
        select: { holdedId: true },
      })
    ).map((document) => document.holdedId),
  );

  return {
    hasEstimate: true,
    numbersUpdated,
    documents: fromEstimate
      .filter((item) => !linked.has(item.id))
      .sort((a, b) => sortableDate(b.date) - sortableDate(a.date))
      .map((item) => ({
        holdedId: item.id,
        type: "invoice" as const,
        number: item.number,
        date: calendarDate(item.date),
        totalCents: item.totalCents,
        draft: item.draft !== false,
      })),
  };
}
