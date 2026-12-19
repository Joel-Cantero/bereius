import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BookingPricingError,
  calculateFinalSettlement,
  countNights,
} from "../../modules/booking/services/pricing.ts";
import { bookingManagementSubject, stayDescription } from "../../modules/booking/wording.ts";

const day = (date) => new Date(`${date}T00:00:00Z`);

test("counts nights across a clock change and rejects inverted dates", () => {
  assert.equal(countNights(day("2027-03-27"), day("2027-03-29")), 2);
  assert.throws(() => countNights(day("2027-03-29"), day("2027-03-27")), BookingPricingError);
});

test("uses the minimum billable headcount and credits amounts already paid", () => {
  assert.deepEqual(
    calculateFinalSettlement({
      startDate: day("2027-06-01"),
      endDate: day("2027-06-03"),
      actualHeadcount: 24,
      agreedUnitPriceCents: 2_500,
      paidAdvanceCents: 42_500,
      paidDepositCents: 20_000,
      creditDeposit: true,
    }),
    {
      units: 60,
      stayTotalCents: 150_000,
      paidAdvanceCents: 42_500,
      creditedDepositCents: 20_000,
      balanceCents: 87_500,
    },
  );
});

test("keeps localized booking subjects and the Holded stay description format", () => {
  assert.deepEqual(["ca", "es", "en"].map(bookingManagementSubject), [
    "Gestió de reserves Berea",
    "Gestión de reservas Berea",
    "Berea booking management",
  ]);
  assert.equal(
    stayDescription(day("2027-01-05"), day("2027-01-07"), 30, "PC"),
    "05/01/27 - 07/01/27 - 30 persones PC",
  );
});
