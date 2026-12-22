import assert from "node:assert/strict";
import { test } from "node:test";

import { documentLineRate, quoteStay } from "../../modules/booking/services/pricing.ts";
import { stayRateLine, stayRateSchema } from "../../modules/booking/stay-rate.ts";

const day = (date) => new Date(`${date}T00:00:00Z`);

const capturedRate = {
  capturedAt: "2027-01-05T00:00:00Z",
  serviceId: "season-old",
  accountId: "sales",
  label: "Pensió completa",
  price: "14.5455",
  taxIncluded: true,
  taxes: ["s_iva_10"],
  discount: 0,
};

test("adds 10% VAT to a net catalogue rate, including previously captured rates", () => {
  for (const source of ["intake", "confirmed"]) {
    const stored = stayRateSchema.parse({ ...capturedRate, source });
    const quote = quoteStay({
      startDate: day("2027-09-10"),
      endDate: day("2027-09-12"),
      headcount: 45,
      rate: documentLineRate(stayRateLine(stored), stored.taxIncluded),
      depositCents: 20_000,
    });

    assert.equal(stored.taxIncluded, false);
    assert.equal(quote.units, 90);
    assert.equal(quote.unitPriceCents, 1_600);
    assert.equal(quote.stayTotalCents, 144_001);
  }
});

test("keeps the tax treatment of a rate captured from an existing estimate", () => {
  const stored = stayRateSchema.parse({
    ...capturedRate,
    source: "estimate",
    estimateId: "estimate-1",
  });

  assert.equal(stored.taxIncluded, true);
});
