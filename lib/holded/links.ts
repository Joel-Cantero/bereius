/**
 * The web app has no per-document route: it opens one from the list view, with
 * the identifier in the fragment. Both shapes are confirmed against real documents.
 */
export function holdedEstimateUrl(estimateId: string): string {
  return `https://app.holded.com/sales/estimates#open:estimate-${estimateId}`;
}

export function holdedInvoiceUrl(invoiceId: string): string {
  return `https://app.holded.com/sales/revenue#open:invoice-${invoiceId}`;
}
