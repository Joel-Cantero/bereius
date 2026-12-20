import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BookingPricingError,
  calculateFinalSettlement,
  calculatePayableFinalSettlement,
  countNights,
} from "../../modules/booking/services/pricing.ts";
import { bookingDeletionRefusal } from "../../modules/booking/deletion.ts";
import {
  nextPaymentReminderAt,
  paymentReminderBody,
} from "../../modules/booking/payment-reminder.ts";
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

test("keeps the deposit when the house was not left clean", () => {
  const settlement = calculatePayableFinalSettlement({
    startDate: day("2027-06-01"),
    endDate: day("2027-06-03"),
    actualHeadcount: 40,
    agreedUnitPriceCents: 2_500,
    paidAdvanceCents: 42_500,
    paidDepositCents: 20_000,
    creditDeposit: false,
  });
  assert.equal(settlement.creditedDepositCents, 0);
  assert.equal(settlement.balanceCents, 157_500);
});

test("refuses a final settlement with nothing left to collect", () => {
  assert.throws(
    () =>
      calculatePayableFinalSettlement({
        startDate: day("2027-06-01"),
        endDate: day("2027-06-02"),
        actualHeadcount: 30,
        agreedUnitPriceCents: 2_000,
        paidAdvanceCents: 40_000,
        paidDepositCents: 20_000,
        creditDeposit: true,
      }),
    (error) => error instanceof BookingPricingError && error.code === "no_balance",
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
