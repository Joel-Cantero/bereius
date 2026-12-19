// @vitest-environment node

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const runIntegrationTests = process.env.RUN_INTEGRATION_TESTS === "true";

import { db } from "@/lib/db";
import {
  approveBooking,
  cancelBooking,
  PaymentError,
  recordPayment,
  rejectBooking,
  updateAdvance,
} from "@/modules/booking/services/decisions";
import { hasFailedStaySync, STAY_CHANGE_JOB_KIND, updateBookingStay } from "@/modules/booking/services/stay-change";
import {
  confirmBookingPaymentCandidate,
  confirmReconciliationProposal,
} from "@/modules/banking/services/reconciliation";
import { BANK_PAYMENT_JOB_KIND } from "@/modules/banking/services/payment-operation";
import { BOOKING_MAIL_JOB_KIND } from "@/modules/booking/services/mail";
import { GOOGLE_CALENDAR_BOOKING_JOB_KIND } from "@/modules/calendar/constants";
import { googleCalendarBookingJobKey } from "@/modules/calendar/services/booking-sync";
import { QUOTE_JOB_KIND } from "@/modules/booking/services/quoting";
import {
  reserveInvoiceJobKey,
} from "@/modules/booking/services/reserve-invoice";
import { createBankingFixtureScope } from "../helpers/banking";

describe.skipIf(!runIntegrationTests)("booking decisions integration", () => {
  const customerIds: string[] = [];
  const userIds: string[] = [];
  const bookingIds: string[] = [];
  const bankingScopes = new Set<ReturnType<typeof createBankingFixtureScope>>();

  async function operator() {
    const email = `operator-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
    const user = await db.user.create({
      data: { email, normalizedEmail: email, status: "ACTIVE" },
    });
    userIds.push(user.id);
    return user;
  }

  async function booking(state: "IN_REVIEW" | "AWAITING_PAYMENT" = "IN_REVIEW") {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const customer = await db.customer.create({
      data: {
        taxId: `D${suffix}`.slice(0, 20),
        name: "Fixture group",
        email: `group-${suffix}@example.test`,
        holdedContactId: "c".repeat(24),
      },
    });
    customerIds.push(customer.id);

    const created = await db.bookingRequest.create({
      data: {
        gravityEntryId: `decision-${suffix}`,
        customerId: customer.id,
        state,
        boardType: "SELF_CATERING",
        startDate: new Date("2027-06-01T00:00:00.000Z"),
        endDate: new Date("2027-06-03T00:00:00.000Z"),
        headcount: 40,
        submittedAt: new Date(),
        ...(state === "AWAITING_PAYMENT"
          ? {
              advanceCents: 43_200,
              depositCents: 20_000,
              paymentDueAt: new Date(),
              decidedAt: new Date("2026-09-10T15:00:00.000Z"),
            }
          : {}),
      },
    });
    bookingIds.push(created.id);
    return created;
  }

  async function pendingProposal(request: Awaited<ReturnType<typeof booking>>) {
    const scope = createBankingFixtureScope("booking-decision-proposal");
    bankingScopes.add(scope);
    const accountData = scope.treasuryAccount({ active: false });
    await db.holdedTreasuryAccount.create({ data: accountData });
    const movementData = scope.movement(accountData, {
      bookingDate: new Date("2026-09-12T00:00:00.000Z"),
      narrative: "Synthetic transfer EST-63200 received",
      amountMinor: BigInt(63_200),
    });
    const movement = await db.bankMovement.create({ data: movementData });
    await db.holdedDocument.create({
      data: {
        bookingRequestId: request.id,
        type: "ESTIMATE",
        holdedId: "b".repeat(24),
        documentNumber: "EST-63200",
        totalCents: 63_200,
        issuedAt: request.decidedAt!,
      },
    });
    const proposal = await db.bankReconciliationProposal.create({
      data: { movementId: movement.id, bookingRequestId: request.id },
    });
    return { movement, proposal };
  }

  afterEach(async () => {
    const operations = await db.bankPaymentOperation.findMany({
      where: { bookingRequestId: { in: bookingIds } }, select: { id: true },
    });
    await db.integrationJob.deleteMany({ where: {
      idempotencyKey: { in: operations.map(({ id }) => `${BANK_PAYMENT_JOB_KIND}:${id}`) },
    } });
    await Promise.all(
      [...bankingScopes].map(async (scope) => {
        await scope.cleanup();
        bankingScopes.delete(scope);
      }),
    );
    await db.integrationJob.deleteMany({
      where: {
        OR: bookingIds.flatMap((id) => [
          { idempotencyKey: `${QUOTE_JOB_KIND}:${id}` },
          { idempotencyKey: reserveInvoiceJobKey(id) },
          { idempotencyKey: { startsWith: `${BOOKING_MAIL_JOB_KIND}:` } },
          { idempotencyKey: googleCalendarBookingJobKey(id) },
          { idempotencyKey: { startsWith: `${STAY_CHANGE_JOB_KIND}:${id}:` } },
        ]),
      },
    });
    await db.bookingRequest.deleteMany({ where: { customerId: { in: customerIds } } });
    await db.customer.deleteMany({ where: { id: { in: customerIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    customerIds.length = 0;
    userIds.length = 0;
    bookingIds.length = 0;
  });

  afterAll(async () => {
    await db.$disconnect();
  });

  it("rejects a second editor working from the old stay", async () => {
    const request = await booking();
    const actor = await operator();
    const update = {
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: request.updatedAt,
      startDate: request.startDate, endDate: request.endDate,
    };

    const results = await Promise.allSettled([
      updateBookingStay({ ...update, headcount: 45 }),
      updateBookingStay({ ...update, headcount: 46 }),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "state_changed" },
    });
    await expect(db.bookingOperationEvent.findMany({
      where: { bookingRequestId: request.id },
    })).resolves.toMatchObject([{ type: "STAY_CHANGED", actorUserId: actor.id }]);
  });

  it("refuses to edit a stay that is no longer editable", async () => {
    const request = await booking();
    await db.bookingRequest.update({ where: { id: request.id }, data: { state: "REJECTED" } });
    const current = await db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } });
    const actor = await operator();
    await expect(updateBookingStay({
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: current.updatedAt,
      startDate: request.startDate, endDate: request.endDate, headcount: 45,
    })).rejects.toMatchObject({ code: "state_changed" });
    await expect(db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }))
      .resolves.toMatchObject({ headcount: request.headcount });
  });

  it("edits an approved stay, recording the change and discarding stale payment proposals", async () => {
    const request = await booking("AWAITING_PAYMENT");
    const { proposal } = await pendingProposal(request);
    const actor = await operator();
    const outcome = await updateBookingStay({
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: request.updatedAt,
      startDate: request.startDate, endDate: new Date("2027-06-04T00:00:00.000Z"), headcount: 45,
    });

    expect(outcome.changed).toBe(true);
    await expect(db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }))
      .resolves.toMatchObject({ state: "AWAITING_PAYMENT", headcount: 45, endDate: new Date("2027-06-04T00:00:00.000Z") });
    await expect(db.bookingOperationEvent.findFirstOrThrow({ where: { bookingRequestId: request.id, type: "STAY_CHANGED" } }))
      .resolves.toMatchObject({
        details: {
          before: { startDate: "2027-06-01", endDate: "2027-06-03", headcount: 40 },
          after: { startDate: "2027-06-01", endDate: "2027-06-04", headcount: 45 },
        },
      });
    await expect(db.bankReconciliationProposal.findUniqueOrThrow({ where: { id: proposal.id } }))
      .resolves.toMatchObject({ status: "INVALIDATED", invalidationCode: "STAY_CHANGED" });
    await db.integrationJob.deleteMany({ where: { idempotencyKey: { in: outcome.jobKeys } } });
  });

  it("asks for confirmation before overlapping another occupying booking", async () => {
    const other = await booking("AWAITING_PAYMENT");
    const request = await booking();
    const actor = await operator();
    const command = {
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: request.updatedAt,
      startDate: new Date("2027-06-02T00:00:00.000Z"), endDate: new Date("2027-06-05T00:00:00.000Z"), headcount: 40,
    };

    await expect(updateBookingStay(command)).rejects.toMatchObject({
      code: "overlap",
      overlaps: [expect.objectContaining({ id: other.id })],
    });
    await expect(updateBookingStay({ ...command, acknowledgeOverlap: true }))
      .resolves.toMatchObject({ changed: true });
  });

  it("unlinks a manual calendar event when the dates change but not when only the headcount does", async () => {
    const request = await booking();
    const actor = await operator();
    await db.calendarBookingLink.create({ data: {
      bookingRequestId: request.id, sourceKey: "s".repeat(64), eventKey: "e".repeat(64), eventUid: "uid",
      occurrenceId: "occ", eventTitle: "Fixture stay", eventStart: "2027-06-01", eventEnd: "2027-06-03",
      allDay: true, bookingStartDate: request.startDate, bookingEndDate: request.endDate,
    } });

    await updateBookingStay({
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: request.updatedAt,
      startDate: request.startDate, endDate: request.endDate, headcount: 45,
    });
    await expect(db.calendarBookingLink.count({ where: { bookingRequestId: request.id } })).resolves.toBe(1);

    const current = await db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } });
    await updateBookingStay({
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: current.updatedAt,
      startDate: request.startDate, endDate: new Date("2027-06-04T00:00:00.000Z"), headcount: 45,
    });
    await expect(db.calendarBookingLink.count({ where: { bookingRequestId: request.id } })).resolves.toBe(0);
    await expect(db.calendarBookingAuditEvent.findMany({ where: { bookingRequestId: request.id } }))
      .resolves.toMatchObject([{ action: "UNLINKED", actorUserId: actor.id, eventTitle: "Fixture stay" }]);
  });

  it("treats a stay job abandoned by an interrupted request as retryable, not running", async () => {
    const request = await booking();
    const actor = await operator();
    const key = `${STAY_CHANGE_JOB_KIND}:${request.id}:interrupted`;
    await db.integrationJob.create({ data: {
      kind: STAY_CHANGE_JOB_KIND, idempotencyKey: key, payload: { bookingRequestId: request.id, send: false },
    } });
    const command = {
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: request.updatedAt,
      startDate: request.startDate, endDate: request.endDate, headcount: 45,
    };

    await expect(hasFailedStaySync(request.id)).resolves.toBe(false);
    await expect(updateBookingStay(command)).rejects.toMatchObject({ code: "busy" });

    await db.integrationJob.update({ where: { idempotencyKey: key }, data: { createdAt: new Date(Date.now() - 16 * 60_000) } });
    await expect(hasFailedStaySync(request.id)).resolves.toBe(true);
    await expect(updateBookingStay(command)).resolves.toMatchObject({ changed: true });
    await expect(db.integrationJob.findUniqueOrThrow({ where: { idempotencyKey: key } }))
      .resolves.toMatchObject({ status: "SUCCEEDED", lastError: "superseded" });
  });

  it("refuses to edit while an awaiting-payment booking already has payments", async () => {
    const request = await booking("AWAITING_PAYMENT");
    const actor = await operator();
    await db.bookingRequest.update({ where: { id: request.id }, data: { payments: { create: {
      amountCents: 43_200, receivedAt: new Date(), recordedById: actor.id,
    } } } });
    const current = await db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } });

    await expect(updateBookingStay({
      bookingRequestId: request.id, actorUserId: actor.id, expectedUpdatedAt: current.updatedAt,
      startDate: request.startDate, endDate: request.endDate, headcount: 41,
    })).rejects.toMatchObject({ code: "busy" });
  });

  it("approving reserves the Holded work and moves the booking to awaiting payment", async () => {
    const actor = await operator();
    const request = await booking("IN_REVIEW");

    const job = await approveBooking({ bookingRequestId: request.id, actorUserId: actor.id });

    const updated = await db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } });
    expect(updated.state).toBe("AWAITING_PAYMENT");
    expect(updated.paymentDueAt).not.toBeNull();

    await expect(
      db.integrationJob.findUniqueOrThrow({ where: { idempotencyKey: `${QUOTE_JOB_KIND}:${request.id}` } }),
    ).resolves.toMatchObject({ id: job.id, status: "CLAIMED", attempts: 1 });
  });

  it("approving without email reserves a held quote and leaves the payment window closed", async () => {
    const actor = await operator();
    const request = await booking("IN_REVIEW");

    await approveBooking({ bookingRequestId: request.id, actorUserId: actor.id, sendQuote: false });

    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "AWAITING_PAYMENT", paymentDueAt: null });
    await expect(
      db.integrationJob.findUniqueOrThrow({ where: { idempotencyKey: `${QUOTE_JOB_KIND}:${request.id}` } }),
    ).resolves.toMatchObject({ payload: { bookingRequestId: request.id, send: false } });
  });

  it("overrides the advance so the amount to confirm follows the edited contract", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");

    await updateAdvance({ bookingRequestId: request.id, actorUserId: actor.id, advanceCents: 30_000 });

    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ advanceCents: 30_000, depositCents: 20_000 });
    await recordPayment({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      amountCents: 50_000,
      receivedAt: new Date(),
    });
    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "AWAITING_PAYMENT" });
  });

  it("refuses to change the advance once the booking is no longer awaiting payment", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    await db.bookingRequest.update({ where: { id: request.id }, data: { state: "CONFIRMED" } });

    await expect(
      updateAdvance({ bookingRequestId: request.id, actorUserId: actor.id, advanceCents: 1 }),
    ).rejects.toMatchObject({ code: "state_changed" });
    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ advanceCents: 43_200 });
  });

  it("queues the quote exactly once even if approval is attempted twice", async () => {
    const actor = await operator();
    const request = await booking("IN_REVIEW");

    await approveBooking({ bookingRequestId: request.id, actorUserId: actor.id });
    await expect(
      approveBooking({ bookingRequestId: request.id, actorUserId: actor.id }),
    ).rejects.toThrow();

    await expect(
      db.integrationJob.count({ where: { idempotencyKey: `${QUOTE_JOB_KIND}:${request.id}` } }),
    ).resolves.toBe(1);
  });

  it("rejecting requires a reason and notifies the requester", async () => {
    const actor = await operator();
    const request = await booking();

    await expect(
      rejectBooking({ bookingRequestId: request.id, actorUserId: actor.id }),
    ).rejects.toMatchObject({ code: "reason_required" });

    await rejectBooking({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      reason: "dates unavailable",
    });

    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "REJECTED" });
    await expect(
      db.integrationJob.count({
        where: { idempotencyKey: `${BOOKING_MAIL_JOB_KIND}:rejected:${request.id}` },
      }),
    ).resolves.toBe(1);
    const mail = await db.integrationJob.findUniqueOrThrow({
      where: { idempotencyKey: `${BOOKING_MAIL_JOB_KIND}:rejected:${request.id}` },
    });
    expect(mail.payload).toMatchObject({
      subject: expect.stringMatching(/^Sol·licitud de reserva no acceptada: /),
      text: expect.stringContaining("Motiu: dates unavailable"),
    });
  });

  it("refuses a decision taken from a stale screen", async () => {
    const actor = await operator();
    const request = await booking();
    await approveBooking({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      expectedFrom: "IN_REVIEW",
    });

    await expect(
      approveBooking({
        bookingRequestId: request.id,
        actorUserId: actor.id,
        expectedFrom: "IN_REVIEW",
      }),
    ).rejects.toMatchObject({ code: "state_changed" });
  });

  it("records a matching transfer and queues Google sync before confirming", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");

    await recordPayment({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      amountCents: 63_200,
      receivedAt: new Date(),
      reference: "PRE-1",
    });

    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "AWAITING_PAYMENT" });
    await expect(
      db.payment.count({ where: { bookingRequestId: request.id } }),
    ).resolves.toBe(1);
    await expect(
      db.integrationJob.findUniqueOrThrow({ where: { idempotencyKey: googleCalendarBookingJobKey(request.id) } }),
    ).resolves.toMatchObject({ kind: GOOGLE_CALENDAR_BOOKING_JOB_KIND, payload: { bookingRequestId: request.id } });
  });

  it("rolls back a manual payment when the booking state is stale", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    await db.bookingRequest.update({
      where: { id: request.id },
      data: { state: "CONFIRMED" },
    });

    await expect(
      recordPayment({
        bookingRequestId: request.id,
        actorUserId: actor.id,
        amountCents: 63_200,
        receivedAt: new Date("2026-09-12T00:00:00.000Z"),
      }),
    ).rejects.toThrow();

    await expect(
      db.payment.count({ where: { bookingRequestId: request.id } }),
    ).resolves.toBe(0);
    await expect(
      db.bookingAuditEvent.count({ where: { bookingRequestId: request.id } }),
    ).resolves.toBe(0);
    await expect(
      db.integrationJob.count({
        where: {
          idempotencyKey: `${BOOKING_MAIL_JOB_KIND}:confirmed:${request.id}`,
        },
      }),
    ).resolves.toBe(0);
  });

  it("records one manual payment and one Google sync job without confirming early", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    const receivedAt = new Date("2026-09-12T00:00:00.000Z");

    await recordPayment({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      amountCents: 63_200,
      receivedAt,
      reference: "Synthetic manual reference",
    });

    await expect(
      db.payment.findMany({ where: { bookingRequestId: request.id } }),
    ).resolves.toMatchObject([
      {
        amountCents: 63_200,
        receivedAt,
        reference: "Synthetic manual reference",
        recordedById: actor.id,
        bankMovementId: null,
      },
    ]);
    await expect(
      db.bookingAuditEvent.findMany({
        where: { bookingRequestId: request.id },
      }),
    ).resolves.toEqual([]);
    await expect(
      db.integrationJob.count({
        where: {
          idempotencyKey: `${BOOKING_MAIL_JOB_KIND}:confirmed:${request.id}`,
        },
      }),
    ).resolves.toBe(0);
    await expect(
      db.integrationJob.count({ where: { idempotencyKey: googleCalendarBookingJobKey(request.id) } }),
    ).resolves.toBe(1);
    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "AWAITING_PAYMENT" });
    await expect(
      db.documentIssuance.count({ where: { bookingRequestId: request.id } }),
    ).resolves.toBe(0);
    await expect(
      db.integrationJob.count({
        where: { idempotencyKey: reserveInvoiceJobKey(request.id) },
      }),
    ).resolves.toBe(0);
  });

  it("does not record a second manual payment while Google sync is pending", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    const command = {
      bookingRequestId: request.id,
      actorUserId: actor.id,
      amountCents: 63_200,
      receivedAt: new Date(),
    };

    await recordPayment(command);
    await expect(recordPayment(command)).rejects.toMatchObject({ code: "state_changed" });
    await expect(db.payment.count({ where: { bookingRequestId: request.id } })).resolves.toBe(1);
    await expect(db.integrationJob.count({ where: { idempotencyKey: googleCalendarBookingJobKey(request.id) } })).resolves.toBe(1);
  });

  it("rolls back a movement-backed decision when the booking state is stale", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    const { movement, proposal } = await pendingProposal(request);
    await db.bookingRequest.update({
      where: { id: request.id },
      data: { state: "CONFIRMED" },
    });

    await expect(
      confirmReconciliationProposal({
        proposalId: proposal.id,
        actorUserId: actor.id,
      }),
    ).rejects.toThrow();

    await expect(
      db.payment.count({ where: { bankMovementId: movement.id } }),
    ).resolves.toBe(0);
    await expect(
      db.bankReconciliationProposal.findUniqueOrThrow({
        where: { id: proposal.id },
      }),
    ).resolves.toMatchObject({ status: "PENDING", decidedAt: null });
    await expect(
      db.bookingAuditEvent.count({ where: { bookingRequestId: request.id } }),
    ).resolves.toBe(0);
  });

  it("queues one movement operation without confirming or issuing legacy mail", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    const { movement, proposal } = await pendingProposal(request);
    const decidedAt = new Date("2026-09-16T15:00:00.000Z");

    await expect(
      confirmReconciliationProposal({
        proposalId: proposal.id,
        actorUserId: actor.id,
        now: decidedAt,
      }),
    ).resolves.toEqual({ bookingRequestId: request.id, operationId: expect.any(String) });

    await expect(db.payment.count({ where: { bankMovementId: movement.id } })).resolves.toBe(0);
    await expect(
      db.bankReconciliationProposal.findUniqueOrThrow({
        where: { id: proposal.id },
      }),
    ).resolves.toMatchObject({
      status: "PENDING",
      decidedById: null,
      decidedAt: null,
    });
    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "AWAITING_PAYMENT" });
    await expect(
      db.bookingAuditEvent.findMany({
        where: { bookingRequestId: request.id },
      }),
    ).resolves.toEqual([]);
    await expect(
      db.integrationJob.count({
        where: {
          idempotencyKey: `${BOOKING_MAIL_JOB_KIND}:confirmed:${request.id}`,
        },
      }),
    ).resolves.toBe(0);
    const operation = await db.bankPaymentOperation.findUniqueOrThrow({ where: { movementId: movement.id } });
    await expect(db.integrationJob.findUniqueOrThrow({
      where: { idempotencyKey: `${BANK_PAYMENT_JOB_KIND}:${operation.id}` },
    })).resolves.toMatchObject({ kind: BANK_PAYMENT_JOB_KIND, payload: { operationId: operation.id } });

    await expect(
      confirmReconciliationProposal({
        proposalId: proposal.id,
        actorUserId: actor.id,
      }),
    ).rejects.toMatchObject({ code: "state_changed" });
    await expect(
      db.payment.count({ where: { bankMovementId: movement.id } }),
    ).resolves.toBe(0);
    await expect(
      db.bookingAuditEvent.count({ where: { bookingRequestId: request.id } }),
    ).resolves.toBe(0);
  });

  it("queues an explicitly selected bank income within 5% with its real amount", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    const scope = createBankingFixtureScope("booking-decision-candidate");
    bankingScopes.add(scope);
    await db.holdedDocument.create({ data: {
      bookingRequestId: request.id, type: "ESTIMATE", holdedId: "b".repeat(24),
      issuedAt: request.decidedAt!, documentNumber: "E-1",
    } });
    const accountData = scope.treasuryAccount({ active: false });
    await db.holdedTreasuryAccount.create({ data: accountData });
    const movement = await db.bankMovement.create({
      data: scope.movement(accountData, {
        bookingDate: new Date("2026-09-11T00:00:00.000Z"),
        narrative: "Synthetic payment without an estimate reference",
        amountMinor: BigInt(66_000),
      }),
    });

    await expect(
      confirmBookingPaymentCandidate({
        bookingRequestId: request.id,
        movementId: movement.id,
        actorUserId: actor.id,
        now: new Date("2026-09-16T15:00:00.000Z"),
      }),
    ).resolves.toEqual({ bookingRequestId: request.id, operationId: expect.any(String) });

    await expect(
      db.bankPaymentOperation.findUniqueOrThrow({ where: { movementId: movement.id } }),
    ).resolves.toMatchObject({
      bookingRequestId: request.id,
      amountCents: 66_000,
      receivedAt: new Date("2026-09-11T00:00:00.000Z"),
      reference: movement.narrative,
      actorUserId: actor.id,
    });
    await expect(
      db.bankReconciliationProposal.findUniqueOrThrow({
        where: {
          movementId_bookingRequestId: {
            movementId: movement.id,
            bookingRequestId: request.id,
          },
        },
      }),
    ).resolves.toMatchObject({ status: "PENDING", decidedById: null });
    await expect(
      db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
    ).resolves.toMatchObject({ state: "AWAITING_PAYMENT" });
    const operation = await db.bankPaymentOperation.findUniqueOrThrow({ where: { movementId: movement.id } });
    await expect(
      db.integrationJob.findUniqueOrThrow({
        where: { idempotencyKey: `${BANK_PAYMENT_JOB_KIND}:${operation.id}` },
      }),
    ).resolves.toMatchObject({
      kind: BANK_PAYMENT_JOB_KIND,
      payload: { operationId: operation.id },
    });
  });

  it.each([63_199, 63_201, 20_000])(
    "refuses a transfer of %i cents and leaves the booking awaiting payment",
    async (amountCents) => {
      const actor = await operator();
      const request = await booking("AWAITING_PAYMENT");

      await expect(
        recordPayment({
          bookingRequestId: request.id,
          actorUserId: actor.id,
          amountCents,
          receivedAt: new Date(),
        }),
      ).rejects.toBeInstanceOf(PaymentError);

      await expect(
        db.bookingRequest.findUniqueOrThrow({ where: { id: request.id } }),
      ).resolves.toMatchObject({ state: "AWAITING_PAYMENT" });
      await expect(
        db.payment.count({ where: { bookingRequestId: request.id } }),
      ).resolves.toBe(0);
    },
  );

  it("cancels a confirmed booking with a recorded reason", async () => {
    const actor = await operator();
    const request = await booking("AWAITING_PAYMENT");
    await recordPayment({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      amountCents: 63_200,
      receivedAt: new Date(),
    });

    await cancelBooking({
      bookingRequestId: request.id,
      actorUserId: actor.id,
      reason: "group called off the trip",
    });

    const events = await db.bookingAuditEvent.findMany({
      where: { bookingRequestId: request.id, toState: "CANCELLED" },
    });
    expect(events).toHaveLength(1);
    expect(events[0]!.reason).toBe("group called off the trip");
    const mail = await db.integrationJob.findUniqueOrThrow({
      where: { idempotencyKey: `${BOOKING_MAIL_JOB_KIND}:cancelled:${request.id}` },
    });
    expect(mail.payload).toMatchObject({
      to: expect.stringMatching(/@example\.test$/),
      subject: expect.stringMatching(/^Reserva cancel·lada: /),
      text: expect.stringContaining("Motiu: group called off the trip"),
    });
    expect((mail.payload as { text: string }).text).toContain("- Persones: 40");
  });
});
