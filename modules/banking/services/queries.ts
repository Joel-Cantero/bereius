import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import {
  BANK_PAYMENT_CANDIDATE_LIMIT,
  BANK_SYNC_INTERVAL_MS,
  BANK_SYNC_MANUAL_COOLDOWN_MS,
  bankMovementFiltersSchema,
} from "@/modules/banking/schema";
import {
  bookingPaymentStartDate,
  estimateNumber,
  expectedPaymentMinor,
  hasEstimateReference,
  isBookingPaymentCandidate,
  isReconciledInHolded,
  notReconciledInHolded,
  paymentAmountBounds,
} from "@/modules/banking/services/payment-matching";
import type {
  BankIntegrationState,
  BankMovementCurrencyTotals,
  BankMovementFilters,
  BankMovementPage,
  BookingPaymentCandidate,
  BankSyncIncidentSummary,
  BankSynchronizationSummary,
  BankSyncRunSummary,
  MovementCandidatesResult,
} from "@/modules/banking/types";
import { ReconciliationError } from "@/modules/banking/services/reconciliation-error";

export const bankPaymentOperationSummarySelect = {
  bookingRequestId: true,
  stage: true,
  status: true,
  lastFailureCode: true,
} as const;

export type {
  BankIntegrationState,
  BankMovementCurrencyTotals,
  BankMovementFilters,
  BankMovementPage,
  BankMovementRow,
  BankSyncIncidentSummary,
  BankSynchronizationSummary,
  BankSyncRunSummary,
  ReconciliationProposalSummary,
} from "@/modules/banking/types";

export const BANK_MOVEMENT_PAGE_SIZE = 50;

const proposalStatuses = {
  PENDING: "pending",
  CONFIRMED: "confirmed",
  DISMISSED: "dismissed",
  INVALIDATED: "invalidated",
} as const;

export function projectBankSyncIncident(incident: {
  code: BankSyncIncidentSummary["code"];
  pageNumber: number;
  itemIndex: number | null;
}): BankSyncIncidentSummary {
  return {
    code: incident.code,
    pageNumber: incident.pageNumber,
    itemIndex: incident.itemIndex,
  };
}

export function resolveBankIntegrationState(input: {
  configured: boolean;
  latestRunStatus: BankSyncRunSummary["status"] | null;
  latestSuccessfulAt: Date | null;
  now: Date;
}): BankIntegrationState {
  if (!input.configured) return "unconfigured";
  if (input.latestRunStatus === "RETRYING") return "retrying";
  if (input.latestRunStatus === "PARTIAL") return "partial";
  if (input.latestRunStatus === "FAILED") return "failed";

  const active = input.latestRunStatus === "QUEUED" || input.latestRunStatus === "RUNNING";
  if (active && !input.latestSuccessfulAt) return "initial_active";
  if (active) return "healthy";

  if (!input.latestSuccessfulAt) return "stale";
  return input.now.getTime() - input.latestSuccessfulAt.getTime() > BANK_SYNC_INTERVAL_MS
    ? "stale"
    : "healthy";
}

export async function listBookingPaymentCandidates(
  bookingRequestId: string,
): Promise<BookingPaymentCandidate[]> {
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    select: {
      state: true,
      decidedAt: true,
      advanceCents: true,
      depositCents: true,
      documents: {
        where: { type: "ESTIMATE" },
        take: 1,
        select: { documentNumber: true, issuedAt: true },
      },
    },
  });
  const operation = await db.bankPaymentOperation.findUnique({
    where: { bookingRequestId },
    select: { id: true },
  });
  if (!booking || booking.state !== "AWAITING_PAYMENT" || operation) {
    return [];
  }

  const paymentStartDate = bookingPaymentStartDate(booking);
  if (!paymentStartDate) return [];
  const expected = expectedPaymentMinor(booking);
  if (expected <= BigInt(0)) return [];
  const bounds = paymentAmountBounds(expected);
  const rows = await db.bankMovement.findMany({
    where: {
      direction: "INCOME",
      currency: "EUR",
      bookingDate: { gte: paymentStartDate },
      amountMinor: { gte: bounds.minimum, lte: bounds.maximum },
      payment: null,
      paymentOperation: null,
      finalPaymentOperation: null,
      ...notReconciledInHolded,
      proposals: {
        none: {
          bookingRequestId,
          status: { in: ["DISMISSED", "INVALIDATED"] },
        },
      },
    },
    select: {
      id: true,
      holdedMovementId: true,
      bookingDate: true,
      narrative: true,
      amountMinor: true,
      currency: true,
      direction: true,
    },
  });
  const documentNumber = estimateNumber(booking);

  return rows
    .filter((movement) => isBookingPaymentCandidate(movement, booking))
    .map((movement) => ({
      movementId: movement.id,
      holdedMovementId: movement.holdedMovementId,
      bookingDate: serializedBankDate(movement.bookingDate)!,
      narrative: movement.narrative,
      amountMinor: movement.amountMinor,
      difference:
        movement.amountMinor >= expected
          ? movement.amountMinor - expected
          : expected - movement.amountMinor,
      currency: movement.currency as "EUR",
      estimateReferenceFound: hasEstimateReference(movement.narrative, documentNumber),
    }))
    .sort((left, right) => {
      if (left.estimateReferenceFound !== right.estimateReferenceFound) {
        return left.estimateReferenceFound ? -1 : 1;
      }
      if (left.difference !== right.difference) {
        return left.difference < right.difference ? -1 : 1;
      }
      const byDate = right.bookingDate.localeCompare(left.bookingDate);
      return byDate || left.holdedMovementId.localeCompare(right.holdedMovementId);
    })
    .slice(0, BANK_PAYMENT_CANDIDATE_LIMIT)
    .map(({ difference, ...candidate }) => ({
      movementId: candidate.movementId,
      bookingDate: candidate.bookingDate,
      narrative: candidate.narrative,
      amountMinor: candidate.amountMinor.toString(),
      expectedAmountMinor: expected.toString(),
      differenceMinor: difference.toString(),
      currency: candidate.currency,
      estimateReferenceFound: candidate.estimateReferenceFound,
    }));
}

/** Unused incoming transfers for exactly the final balance, received since the stay began. */
export async function listFinalPaymentCandidates(
  bookingRequestId: string,
): Promise<BookingPaymentCandidate[]> {
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    select: {
      state: true,
      startDate: true,
      finalBalanceCents: true,
      finalPaymentOperation: { select: { id: true } },
      documents: { where: { type: "ESTIMATE" }, take: 1, select: { documentNumber: true } },
    },
  });
  if (
    !booking ||
    booking.state !== "AWAITING_FINAL_PAYMENT" ||
    booking.finalPaymentOperation ||
    booking.finalBalanceCents === null ||
    booking.finalBalanceCents <= 0
  ) {
    return [];
  }
  const expected = BigInt(booking.finalBalanceCents);
  const rows = await db.bankMovement.findMany({
    where: {
      direction: "INCOME",
      currency: "EUR",
      bookingDate: { gte: booking.startDate },
      amountMinor: expected,
      payment: null,
      paymentOperation: null,
      finalPaymentOperation: null,
      ...notReconciledInHolded,
    },
    orderBy: [{ bookingDate: "desc" }, { holdedMovementId: "asc" }],
    take: BANK_PAYMENT_CANDIDATE_LIMIT,
    select: { id: true, bookingDate: true, narrative: true, amountMinor: true },
  });
  const documentNumber = booking.documents[0]?.documentNumber ?? null;
  return rows.map((movement) => ({
    movementId: movement.id,
    bookingDate: serializedBankDate(movement.bookingDate)!,
    narrative: movement.narrative,
    amountMinor: movement.amountMinor.toString(),
    expectedAmountMinor: expected.toString(),
    differenceMinor: "0",
    currency: "EUR" as const,
    estimateReferenceFound: hasEstimateReference(movement.narrative, documentNumber),
  }));
}

export async function listMovementBookingCandidates(
  movementId: string,
  page = 1,
): Promise<Extract<MovementCandidatesResult, { status: "ready" }>> {
  const movement = await db.bankMovement.findUnique({
    where: { id: movementId },
    include: { payment: true, paymentOperation: true, finalPaymentOperation: true },
  });
  if (
    !movement ||
    movement.payment ||
    movement.paymentOperation ||
    movement.finalPaymentOperation ||
    movement.direction !== "INCOME" ||
    movement.currency !== "EUR"
  ) {
    throw new ReconciliationError("movement_ineligible");
  }
  if (isReconciledInHolded(movement)) {
    throw new ReconciliationError("movement_reconciled_in_holded");
  }
  const bookings = await db.bookingRequest.findMany({
    where: {
      state: "AWAITING_PAYMENT",
      bankPaymentOperation: null,
      payments: { none: {} },
      documents: {
        some: {
          type: "ESTIMATE",
          issuedAt: { lte: new Date(movement.bookingDate.getTime() + 86_399_999) },
        },
      },
      bankReconciliationProposals: {
        none: { movementId, status: { in: ["DISMISSED", "INVALIDATED"] } },
      },
    },
    select: {
      id: true,
      state: true,
      decidedAt: true,
      advanceCents: true,
      depositCents: true,
      startDate: true,
      endDate: true,
      customer: { select: { name: true } },
      documents: {
        where: { type: "ESTIMATE" },
        take: 1,
        select: { documentNumber: true, issuedAt: true },
      },
    },
  });
  // Final balances are matched exactly, so they come first and need no proximity check.
  const finalBookings =
    movement.amountMinor <= BigInt(2_147_483_647)
      ? await db.bookingRequest.findMany({
          where: {
            state: "AWAITING_FINAL_PAYMENT",
            finalPaymentOperation: null,
            finalBalanceCents: Number(movement.amountMinor),
            startDate: { lte: movement.bookingDate },
          },
          orderBy: [{ startDate: "asc" }, { id: "asc" }],
          select: {
            id: true,
            startDate: true,
            endDate: true,
            customer: { select: { name: true } },
            documents: { where: { type: "ESTIMATE" }, take: 1, select: { documentNumber: true } },
          },
        })
      : [];
  const finalCandidates = finalBookings.map((booking) => ({
    kind: "final" as const,
    bookingRequestId: booking.id,
    customerName: booking.customer.name,
    startDate: booking.startDate.toISOString().slice(0, 10),
    endDate: booking.endDate.toISOString().slice(0, 10),
    estimateNumber: booking.documents[0]?.documentNumber ?? "",
    expectedAmountMinor: movement.amountMinor.toString(),
    difference: BigInt(0),
    reference: hasEstimateReference(
      movement.narrative,
      booking.documents[0]?.documentNumber ?? null,
    ),
  }));
  const advanceCandidates = bookings
    .filter((booking) => isBookingPaymentCandidate(movement, booking))
    .map((booking) => {
      const expected = expectedPaymentMinor(booking);
      return {
        kind: "advance" as const,
        bookingRequestId: booking.id,
        customerName: booking.customer.name,
        startDate: booking.startDate.toISOString().slice(0, 10),
        endDate: booking.endDate.toISOString().slice(0, 10),
        estimateNumber: estimateNumber(booking) ?? "",
        expectedAmountMinor: expected.toString(),
        difference:
          movement.amountMinor >= expected
            ? movement.amountMinor - expected
            : expected - movement.amountMinor,
        reference: hasEstimateReference(movement.narrative, estimateNumber(booking)),
      };
    })
    .sort(
      (a, b) =>
        Number(b.reference) - Number(a.reference) ||
        (a.difference === b.difference ? 0 : a.difference < b.difference ? -1 : 1) ||
        a.startDate.localeCompare(b.startDate) ||
        a.bookingRequestId.localeCompare(b.bookingRequestId),
    );
  const candidates = [...finalCandidates, ...advanceCandidates];
  return {
    status: "ready",
    total: candidates.length,
    candidates: candidates
      .slice((page - 1) * BANK_PAYMENT_CANDIDATE_LIMIT, page * BANK_PAYMENT_CANDIDATE_LIMIT)
      .map((candidate) => ({
        kind: candidate.kind,
        bookingRequestId: candidate.bookingRequestId,
        customerName: candidate.customerName,
        startDate: candidate.startDate,
        endDate: candidate.endDate,
        estimateNumber: candidate.estimateNumber,
        expectedAmountMinor: candidate.expectedAmountMinor,
        differenceMinor: candidate.difference.toString(),
      })),
  };
}

export class BankMovementQueryError extends Error {
  constructor(readonly code: "invalid_filter") {
    super(code);
    this.name = "BankMovementQueryError";
  }
}

function bankDate(value: string) {
  return new Date(`${value}T00:00:00.000Z`);
}

function serializedBankDate(value: Date | null) {
  return value?.toISOString().slice(0, 10) ?? null;
}

function isNonterminalRun(status: BankSyncRunSummary["status"] | undefined) {
  return status === "QUEUED" || status === "RUNNING" || status === "RETRYING";
}

export async function queryBankMovements(
  filters: BankMovementFilters,
  options: { now?: Date } = {},
): Promise<BankMovementPage> {
  const parsed = bankMovementFiltersSchema.parse(filters);
  const now = options.now ?? new Date();
  const [accountRows, currencyRows, activeAccount, latestManualRun, pendingProposalCount] =
    await Promise.all([
      db.holdedTreasuryAccount.findMany({
        orderBy: [{ displayName: "asc" }, { holdedAccountId: "asc" }],
        select: { holdedAccountId: true, displayName: true },
      }),
      db.bankMovement.findMany({
        distinct: ["currency"],
        orderBy: { currency: "asc" },
        select: { currency: true },
      }),
      db.holdedTreasuryAccount.findFirst({
        where: { active: true },
        select: {
          id: true,
          lastSuccessfulAt: true,
          syncRuns: {
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: 1,
            select: {
              id: true,
              status: true,
              trigger: true,
              pageCount: true,
              itemCount: true,
              insertedCount: true,
              updatedCount: true,
              unchangedCount: true,
              incidentCount: true,
              attemptCount: true,
              failureCode: true,
              createdAt: true,
              startedAt: true,
              nextAttemptAt: true,
              finishedAt: true,
              incidents: {
                orderBy: [{ pageNumber: "asc" }, { itemIndex: "asc" }, { id: "asc" }],
                select: {
                  code: true,
                  pageNumber: true,
                  itemIndex: true,
                },
              },
            },
          },
        },
      }),
      db.bankSyncRun.findFirst({
        where: { trigger: "MANUAL", account: { active: true } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { createdAt: true },
      }),
      db.bankReconciliationProposal.count({ where: { status: "PENDING" } }),
    ]);
  const accounts = accountRows.map((account) => ({
    id: account.holdedAccountId,
    name: account.displayName,
  }));
  const currencies = currencyRows.map(({ currency }) => currency);
  const latestRun = activeAccount?.syncRuns[0] ?? null;
  const manualRefreshAvailableAt = latestManualRun
    ? new Date(latestManualRun.createdAt.getTime() + BANK_SYNC_MANUAL_COOLDOWN_MS)
    : null;
  const manualCooldownActive = Boolean(manualRefreshAvailableAt && manualRefreshAvailableAt > now);
  const synchronization: BankSynchronizationSummary = {
    configured: Boolean(activeAccount),
    latestRun: latestRun
      ? {
          id: latestRun.id,
          status: latestRun.status,
          trigger: latestRun.trigger,
          pageCount: latestRun.pageCount,
          itemCount: latestRun.itemCount,
          insertedCount: latestRun.insertedCount,
          updatedCount: latestRun.updatedCount,
          unchangedCount: latestRun.unchangedCount,
          incidentCount: latestRun.incidentCount,
          attemptCount: latestRun.attemptCount,
          failureCode: latestRun.failureCode,
          createdAt: latestRun.createdAt.toISOString(),
          startedAt: latestRun.startedAt?.toISOString() ?? null,
          nextAttemptAt: latestRun.nextAttemptAt?.toISOString() ?? null,
          finishedAt: latestRun.finishedAt?.toISOString() ?? null,
          retryEligible: latestRun.status === "PARTIAL" || latestRun.status === "FAILED",
        }
      : null,
    latestSuccessfulAt: activeAccount?.lastSuccessfulAt?.toISOString() ?? null,
    incidents: latestRun?.incidents.map(projectBankSyncIncident) ?? [],
    pendingProposalCount,
    integrationState: resolveBankIntegrationState({
      configured: Boolean(activeAccount),
      latestRunStatus: latestRun?.status ?? null,
      latestSuccessfulAt: activeAccount?.lastSuccessfulAt ?? null,
      now,
    }),
    manualRefreshAllowed: Boolean(
      activeAccount && !isNonterminalRun(latestRun?.status) && !manualCooldownActive,
    ),
    manualRefreshAvailableAt: manualCooldownActive
      ? (manualRefreshAvailableAt?.toISOString() ?? null)
      : null,
  };

  if (
    (parsed.account && !accounts.some(({ id }) => id === parsed.account)) ||
    (parsed.currency && !currencies.includes(parsed.currency))
  ) {
    throw new BankMovementQueryError("invalid_filter");
  }

  const where: Prisma.BankMovementWhereInput = {
    direction: "INCOME",
    ...(parsed.reconciliation === "pending"
      ? { payment: null }
      : parsed.reconciliation === "reconciled"
        ? { payment: { isNot: null } }
        : {}),
    ...(parsed.from || parsed.to
      ? {
          bookingDate: {
            ...(parsed.from ? { gte: bankDate(parsed.from) } : {}),
            ...(parsed.to ? { lte: bankDate(parsed.to) } : {}),
          },
        }
      : {}),
    ...(parsed.account ? { account: { holdedAccountId: parsed.account } } : {}),
    ...(parsed.currency ? { currency: parsed.currency } : {}),
    ...(parsed.q ? { narrative: { contains: parsed.q, mode: "insensitive" } } : {}),
  };

  const [rows, totalRows, groupedTotals] = await Promise.all([
    db.bankMovement.findMany({
      where,
      orderBy: [{ bookingDate: "desc" }, { holdedMovementId: "asc" }],
      skip: (parsed.page - 1) * BANK_MOVEMENT_PAGE_SIZE,
      take: BANK_MOVEMENT_PAGE_SIZE,
      select: {
        id: true,
        bookingDate: true,
        valueDate: true,
        narrative: true,
        amountMinor: true,
        currency: true,
        direction: true,
        payment: { select: { id: true } },
        providerStatus: true,
        paymentOperation: { select: bankPaymentOperationSummarySelect },
        finalPaymentOperation: { select: bankPaymentOperationSummarySelect },
        account: { select: { holdedAccountId: true, displayName: true } },
        proposals: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            status: true,
            movementId: true,
            bookingRequestId: true,
            createdAt: true,
            decidedAt: true,
            decidedBy: { select: { name: true, email: true } },
            bookingRequest: {
              select: {
                documents: {
                  where: { type: "ESTIMATE" },
                  take: 1,
                  select: { documentNumber: true },
                },
              },
            },
          },
        },
      },
    }),
    db.bankMovement.count({ where }),
    db.bankMovement.groupBy({
      by: ["currency"],
      where,
      _sum: { amountMinor: true },
    }),
  ]);

  const totalsByCurrency = new Map<string, BankMovementCurrencyTotals>();
  for (const group of groupedTotals) {
    const totals = totalsByCurrency.get(group.currency) ?? {
      currency: group.currency,
      incomeMinor: "0",
    };
    const amount = group._sum.amountMinor ?? BigInt(0);
    totals.incomeMinor = amount.toString();
    totalsByCurrency.set(group.currency, totals);
  }

  return {
    rows: rows.map((row) => ({
      id: row.id,
      date: serializedBankDate(row.bookingDate)!,
      valueDate: serializedBankDate(row.valueDate),
      concept: row.narrative,
      reference: row.narrative,
      counterparty: null,
      account: {
        id: row.account.holdedAccountId,
        name: row.account.displayName,
      },
      amountMinor: row.amountMinor.toString(),
      currency: row.currency,
      status: row.payment ? "reconciled" : "pending",
      direction: row.direction === "INCOME" ? "income" : "expense",
      reconciledInHolded: isReconciledInHolded(row),
      operation: row.paymentOperation,
      finalOperation: row.finalPaymentOperation,
      proposals: row.proposals.map((proposal) => ({
        id: proposal.id,
        status: proposalStatuses[proposal.status],
        movementId: proposal.movementId,
        bookingRequestId: proposal.bookingRequestId,
        estimateNumber: proposal.bookingRequest.documents[0]?.documentNumber ?? "",
        amountMinor: row.amountMinor.toString(),
        currency: row.currency,
        movementDate: serializedBankDate(row.bookingDate)!,
        narrative: row.narrative,
        createdAt: proposal.createdAt.toISOString(),
        decidedAt: proposal.decidedAt?.toISOString() ?? null,
        decidedByDisplay: proposal.decidedBy?.name?.trim() || proposal.decidedBy?.email || null,
      })),
    })),
    totalRows,
    page: parsed.page,
    pageSize: BANK_MOVEMENT_PAGE_SIZE,
    totals: [...totalsByCurrency.values()].toSorted((left, right) =>
      left.currency.localeCompare(right.currency),
    ),
    accounts,
    currencies,
    synchronization,
  };
}
