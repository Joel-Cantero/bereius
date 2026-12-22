import { createHash } from "node:crypto";

import { z } from "zod";

import type { HoldedDocumentLine } from "@/lib/holded/client";

export const stayRateSchema = z
  .object({
    source: z.enum(["intake", "confirmed", "estimate"]),
    estimateId: z.string().min(1).optional(),
    capturedAt: z.iso.datetime(),
    serviceId: z.string().min(1).nullable(),
    accountId: z.string().min(1),
    label: z.string().min(1).nullable(),
    price: z.string().refine((value) => Number.isFinite(Number(value)) && Number(value) > 0),
    taxIncluded: z.boolean(),
    taxes: z.array(z.string()),
    discount: z.number().min(0).max(100),
  })
  // Catalogue prices are net, including snapshots saved with the old flag.
  .transform((rate) => (rate.source === "estimate" ? rate : { ...rate, taxIncluded: false }));

export type StayRate = z.infer<typeof stayRateSchema>;

export function selectStayService(
  sku: string,
  serviceIdsBySku: Readonly<Record<string, string>>,
  customerServiceId: string | null,
  negotiatedServiceId?: string,
): string | undefined {
  return customerServiceId ?? negotiatedServiceId ?? serviceIdsBySku[sku];
}

export function rateForEstimate(rate: StayRate | null, estimateId: string): StayRate | null {
  return rate?.estimateId === estimateId ? rate : null;
}

export function stayRateRevision(booking: { id: string; updatedAt: Date }, rate: StayRate): string {
  const { capturedAt: _capturedAt, ...terms } = stayRateSchema.parse(rate);
  return createHash("sha256")
    .update(JSON.stringify([booking.id, booking.updatedAt, terms]))
    .digest("hex");
}

export function stayRateLine(rate: StayRate): HoldedDocumentLine {
  return {
    serviceId: rate.serviceId ?? undefined,
    accountId: rate.accountId,
    name: rate.label ?? undefined,
    units: 1,
    price: Number(rate.price),
    taxes: rate.taxes,
    discount: rate.discount,
  };
}
