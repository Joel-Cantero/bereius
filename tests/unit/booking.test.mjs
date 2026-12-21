import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BookingPricingError,
  calculateFinalSettlement,
  calculatePayableFinalSettlement,
  classifySettlementLines,
  countNights,
  documentLineRate,
  preciseNetLines,
  quoteStay,
  resolveServiceSku,
} from "../../modules/booking/services/pricing.ts";
import { bookingDeletionRefusal } from "../../modules/booking/deletion.ts";
import {
  nextPaymentReminderAt,
  paymentReminderBody,
} from "../../modules/booking/payment-reminder.ts";
import { bookingManagementSubject, stayDescription } from "../../modules/booking/wording.ts";
import {
  rateForEstimate,
  selectStayService,
  stayRateLine,
  stayRateRevision,
} from "../../modules/booking/stay-rate.ts";

const day = (date) => new Date(`${date}T00:00:00Z`);

const frozen = {
  source: "intake",
  capturedAt: "2027-01-05T00:00:00Z",
  serviceId: "season-old",
  accountId: "sales",
  label: "Pensió completa",
  price: "30.1234",
  taxIncluded: true,
  taxes: ["s_iva_10"],
  discount: 0,
};

test("a new band and a new catalogue price do not replace the original tariff", () => {
  const correctedHeadcount = 40;
  const newSku = resolveServiceSku("FULL_BOARD", correctedHeadcount);
  assert.equal(newSku, "pc40");
  assert.equal(selectStayService(newSku, { pc40: "season-new" }, null), "season-new");
  const agreed = rateForEstimate({ ...frozen, estimateId: "issued" }, "issued");
  const line = stayRateLine(agreed);
  const result = quoteStay({
    startDate: day("2027-06-01"),
    endDate: day("2027-06-03"),
    headcount: correctedHeadcount,
    rate: documentLineRate(line, agreed.taxIncluded),
    depositCents: 20_000,
  });
  assert.equal(rateForEstimate(agreed, "unrelated-import"), null);
  assert.equal(line.serviceId, "season-old");
  assert.equal(result.units, 80);
  assert.equal(result.stayTotalCents, 240_987);
});

test("honors the per-customer service before the negotiated and standard tariff", () => {
  const catalogue = { pc30: "standard" };
  assert.equal(selectStayService("pc30", catalogue, "override", "negotiated"), "override");
  assert.equal(selectStayService("pc30", catalogue, null, "negotiated"), "negotiated");
  assert.equal(selectStayService("pc30", catalogue, null), "standard");
});

test("tariff confirmation becomes stale if the exact price or booking changed", () => {
  const booking = { id: "booking", updatedAt: day("2027-01-05") };
  const first = stayRateRevision(booking, frozen);
  assert.equal(first, stayRateRevision(booking, { ...frozen, capturedAt: "2027-01-06T00:00:00Z" }));
  assert.notEqual(first, stayRateRevision(booking, { ...frozen, price: "30.1235" }));
  assert.notEqual(first, stayRateRevision({ ...booking, updatedAt: day("2027-01-07") }, frozen));
});

test("counts nights across a clock change and rejects inverted dates", () => {
  assert.equal(countNights(day("2027-03-27"), day("2027-03-29")), 2);
  assert.throws(() => countNights(day("2027-03-29"), day("2027-03-27")), BookingPricingError);
});

const rate = { price: 25, vatPercent: 10, discount: 0, taxIncluded: true };

test("uses the estimate's exact net price and units, rounding VAT after the line base", () => {
  assert.deepEqual(
    calculateFinalSettlement({
      units: 50,
      rate: { ...rate, price: 30.9092, taxIncluded: false },
      otherLinesCents: 0,
      paidAdvanceCents: 51_000,
      paidDepositCents: 20_000,
      creditDeposit: true,
    }),
    {
      units: 50,
      stayTotalCents: 170_001,
      paidAdvanceCents: 51_000,
      creditedDepositCents: 20_000,
      balanceCents: 99_001,
    },
  );
});

test("bills edited units directly and keeps other lines without crediting a retained deposit", () => {
  const settlement = calculatePayableFinalSettlement({
    units: 24,
    rate,
    otherLinesCents: 5_000,
    paidAdvanceCents: 42_500,
    paidDepositCents: 20_000,
    creditDeposit: false,
  });
  assert.equal(settlement.creditedDepositCents, 0);
  assert.equal(settlement.balanceCents, 22_500);
});

test("refuses a final settlement with nothing left to collect", () => {
  assert.throws(
    () =>
      calculatePayableFinalSettlement({
        units: 10,
        rate,
        otherLinesCents: 0,
        paidAdvanceCents: 40_000,
        paidDepositCents: 20_000,
        creditDeposit: true,
      }),
    (error) => error instanceof BookingPricingError && error.code === "no_balance",
  );
});

test("recovers the unrounded stay price from the Holded subtotal", () => {
  const stay = { name: "Pensió completa", units: 50, price: 30.91, taxes: ["s_iva_10"] };
  const deposit = { name: "Dipòsit", units: 1, price: 200, taxes: ["s_iva_nosujeto"] };

  const lines = preciseNetLines([stay, deposit], 174_546);
  assert.equal(lines?.[0].price, 30.9092);
  assert.equal(lines?.[1], deposit);
  // Two taxed lines, or a subtotal far from the rounded price, cannot be resolved.
  assert.equal(preciseNetLines([stay, { ...stay }], 309_092), null);
  assert.equal(preciseNetLines([stay], 160_000), null);
  assert.equal(preciseNetLines([stay], null), null);
});

test("recognizes an imported stay by its concept and removes prior deductions on retry", () => {
  const stay = {
    line: { name: "Pensió completa (entre 25 i 39 places)", units: 50, price: 30.9092 },
  };
  const addon = { line: { name: "Neteja", units: 1, price: 25 } };
  const advance = { line: { name: "Bestreta", units: 1, price: -510 } };
  const deposit = { line: { serviceId: "deposit", units: 1, price: -200 } };
  const result = classifySettlementLines(
    [stay, addon, advance, deposit],
    new Set(["pc30"]),
    ["advance", "deposit"],
    ["Bestreta", "Dipòsit retornat"],
  );
  assert.equal(result.match, stay);
  assert.deepEqual(result.kept, [stay, addon]);
});

test("leaves an ambiguous stay to the operator without guessing a tariff or quantity", () => {
  const first = { line: { name: "Pensió completa", units: 50, price: 25 } };
  const second = { line: { serviceId: "dc30", units: 0, price: 15 } };
  const result = classifySettlementLines([first, second], new Set(["dc30"]), [], []);
  assert.equal(result.match, null);
  assert.deepEqual(result.replacements, [first, second]);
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

test("only allows deleting closed bookings without money or pending work", () => {
  const clean = {
    state: "CANCELLED",
    paymentCount: 0,
    hasBankPaymentOperation: false,
    reconciliationProposalCount: 0,
    invoiceIssuanceCount: 0,
    nonEstimateDocumentCount: 0,
    googleCalendarEventStatus: "DELETED",
    activeJobCount: 0,
  };
  assert.equal(bookingDeletionRefusal(clean), null);
  assert.equal(
    bookingDeletionRefusal({ ...clean, state: "REJECTED", googleCalendarEventStatus: null }),
    null,
  );
  assert.equal(bookingDeletionRefusal({ ...clean, state: "APPROVED" }), "state");
  assert.equal(bookingDeletionRefusal({ ...clean, paymentCount: 1 }), "money");
  assert.equal(bookingDeletionRefusal({ ...clean, hasBankPaymentOperation: true }), "money");
  assert.equal(bookingDeletionRefusal({ ...clean, nonEstimateDocumentCount: 1 }), "money");
  assert.equal(bookingDeletionRefusal({ ...clean, invoiceIssuanceCount: 1 }), "money");
  assert.equal(bookingDeletionRefusal({ ...clean, googleCalendarEventStatus: "CREATED" }), "busy");
  assert.equal(bookingDeletionRefusal({ ...clean, activeJobCount: 1 }), "busy");
});

test("allows one payment reminder per 24 hours", () => {
  const sentAt = new Date("2027-01-10T09:00:00Z");
  assert.equal(nextPaymentReminderAt(null, sentAt), null);
  assert.deepEqual(
    nextPaymentReminderAt(sentAt, new Date("2027-01-11T08:59:59Z")),
    new Date("2027-01-11T09:00:00Z"),
  );
  assert.equal(nextPaymentReminderAt(sentAt, new Date("2027-01-11T09:00:00Z")), null);
});

test("omits the transfer reference and contact line when they are unknown", () => {
  const body = paymentReminderBody({
    greeting: "Hola",
    intro: "Intro",
    urgency: "Urgent",
    details: "Dades:",
    stay: ["Entrada", "Sortida"],
    reference: null,
    alreadyPaid: "Ja pagat",
    questions: null,
    closing: "Adeu",
  });
  assert.equal(body, "Hola\n\nIntro\nUrgent\n\nDades:\n- Entrada\n- Sortida\n\nJa pagat\n\nAdeu");
});
