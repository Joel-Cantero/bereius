import "server-only";

import { createHash } from "node:crypto";

import { db } from "@/lib/db";
import {
  createHoldedClient,
  HoldedError,
  type HoldedClient,
  type HoldedDocumentLine,
} from "@/lib/holded/client";
import { logger } from "@/lib/logger";
import { transitionBooking } from "@/modules/booking/services/lifecycle";
import { recordBookingOperation } from "@/modules/booking/services/operations";
import {
  BookingPricingError,
  calculatePayableFinalSettlement,
  classifySettlementLines,
  settlementLineTotal,
  documentLineRate,
  preciseNetLines,
  validFinalUnits,
  VAT_PERCENT,
} from "@/modules/booking/services/pricing";
import { prepareAndDeliverEstimate } from "@/modules/booking/services/quoting";
import {
  IntegrationSettingsError,
  normalizeTaxId,
  resolveIntegration,
  type HoldedConfig,
} from "@/modules/booking/services/settings";
import {
  finalSettlementNotes,
  RECEIVED_ADVANCE_LINE,
  RETURNED_DEPOSIT_LINE,
  settlementStayDescription,
} from "@/modules/booking/wording";

export class FinalSettlementError extends Error {
  constructor(
    readonly code:
      | "unknown_booking"
      | "wrong_state"
      | "busy"
      | "missing_terms"
      | "invalid_units"
      | "terms_changed"
      | "holded_unavailable"
      | "no_balance"
      | "estimate_unverified"
      | "estimate_rejected"
      | "incomplete_configuration"
      | "delivery_failed"
      | "delivery_unknown",
    /** Non-identifying diagnostic for logs. */
    readonly detail?: string,
  ) {
    super(code);
    this.name = "FinalSettlementError";
  }
}

type SettlementBooking = {
  id: string;
  updatedAt: Date;
  advanceCents: number | null;
  depositCents: number | null;
  customer: {
    id: string;
    taxId: string;
    holdedContactId: string | null;
    negotiatedServiceId: string | null;
  };
  payments: readonly unknown[];
};

function rateOf(line: HoldedDocumentLine, taxIncluded: boolean) {
  const rate = documentLineRate(line, taxIncluded);
  if (!rate) {
    throw new FinalSettlementError(
      "estimate_unverified",
      `line_rate: taxes=${(line.taxes ?? []).join("+") || "none"} discount=${line.discount ?? 0}`,
    );
  }
  return rate;
}

function tariffLine(
  service: Awaited<ReturnType<HoldedClient["readService"]>>,
  id: string,
  taxIncluded: boolean,
): HoldedDocumentLine {
  const gross = service.price ?? service.priceCents / 100;
  if (!service.accountId || gross <= 0) throw new FinalSettlementError("incomplete_configuration");
  return {
    serviceId: id,
    accountId: service.accountId,
    units: 1,
    price: taxIncluded ? gross : (gross * 100) / (100 + VAT_PERCENT),
    taxes: [`s_iva_${VAT_PERCENT}`],
  };
}

async function loadTerms(
  booking: SettlementBooking,
  estimateId: string,
  client: HoldedClient,
  config: HoldedConfig,
) {
  if (
    booking.advanceCents === null ||
    booking.advanceCents <= 0 ||
    booking.depositCents === null ||
    booking.depositCents < 0 ||
    booking.payments.length === 0
  ) {
    throw new FinalSettlementError("missing_terms");
  }
  const storedContactId = booking.customer.holdedContactId;
  const document = await client.readEstimateDetail(estimateId);
  const contactId = document.contactId;
  if (document.id !== estimateId) {
    throw new FinalSettlementError("estimate_unverified", "estimate_id");
  }
  if (storedContactId && contactId !== storedContactId) {
    throw new FinalSettlementError("estimate_unverified", "contact_id");
  }
  if (!storedContactId) {
    // Customers linked to Holded outside bereius: Holded may hold several contacts with the
    // same tax ID, so the estimate's own contact must carry the customer's.
    const contact = await client.getContact(contactId, { fresh: true });
    if (
      !contact?.taxId ||
      normalizeTaxId(contact.taxId) !== normalizeTaxId(booking.customer.taxId)
    ) {
      throw new FinalSettlementError("estimate_unverified", "contact_tax_id");
    }
    // Delivery and the final payment read the stored link, so it is recorded once verified.
    await db.customer.updateMany({
      where: { id: booking.customer.id, holdedContactId: null },
      data: { holdedContactId: contactId },
    });
  }
  if (!config.advanceServiceId || !config.depositServiceId) {
    throw new FinalSettlementError("incomplete_configuration");
  }
  const stayIds = new Set([
    ...Object.values(config.serviceIdsBySku),
    ...(config.negotiatedServiceId ? [config.negotiatedServiceId] : []),
    ...(booking.customer.negotiatedServiceId ? [booking.customer.negotiatedServiceId] : []),
  ]);
  const priced = (taxIncluded: boolean, lines = document.items) => {
    const entries = lines.map((line, index) => {
      const rate = rateOf(line, taxIncluded);
      return { line, rate, index, totalCents: settlementLineTotal(rate, line.units) };
    });
    return { taxIncluded, entries, cents: entries.reduce((sum, e) => sum + e.totalCents, 0) };
  };
  // Holded's tax_included flag does not always describe the stored line prices (estimates flagged
  // tax-inclusive may hold net prices), so the reading that reproduces the total is used and
  // written back explicitly.
  const readings = [priced(document.taxIncluded), priced(!document.taxIncluded)];
  const precise = preciseNetLines(document.items, document.subtotalCents);
  if (precise) readings.push(priced(false, precise));
  const reading = readings.find((candidate) => candidate.cents === document.totalCents);
  if (!reading) {
    throw new FinalSettlementError(
      "estimate_unverified",
      `total: lines=${readings.map((r) => `${r.cents}(taxIncluded=${r.taxIncluded})`).join("/")} estimate=${document.totalCents}`,
    );
  }
  const { taxIncluded, entries } = reading;
  const remote = { ...document, taxIncluded };
  const { kept, match, replacements } = classifySettlementLines(
    entries,
    stayIds,
    [config.advanceServiceId, config.depositServiceId],
    [RECEIVED_ADVANCE_LINE.name, RETURNED_DEPOSIT_LINE.name],
  );
  const subtotalCents = kept.reduce((sum, entry) => sum + entry.totalCents, 0);
  const tariffs = match
    ? []
    : await Promise.all(
        Object.entries(config.serviceIdsBySku).map(async ([sku, id]) => {
          const service = await client.readService(id, { fresh: true });
          const line = {
            ...tariffLine(service, id, taxIncluded),
            name: service.name ?? (sku.startsWith("pc") ? "Pensió completa" : "Dret de cuina"),
          };
          return { sku, line, rate: rateOf(line, taxIncluded) };
        }),
      );
  if (!match && tariffs.length === 0) {
    throw new FinalSettlementError("incomplete_configuration");
  }
  const revision = createHash("sha256")
    .update(JSON.stringify([remote, tariffs, booking.advanceCents, booking.depositCents]))
    .digest("hex");
  return { remote, contactId, kept, subtotalCents, match, replacements, tariffs, revision };
}

export async function getFinalSettlementTerms(booking: SettlementBooking, estimateId: string) {
  try {
    const { config, secret } = await resolveIntegration("HOLDED");
    const client = createHoldedClient(secret, undefined, "booking.final-settlement");
    const terms = await loadTerms(booking, estimateId, client, config);
    return {
      status: "ready" as const,
      revision: terms.revision,
      estimateNumber: terms.remote.number,
      subtotalCents: terms.subtotalCents,
      match: terms.match
        ? {
            index: terms.match.index,
            name: terms.match.line.name,
            units: terms.match.line.units,
            totalCents: terms.match.totalCents,
            rate: terms.match.rate,
          }
        : null,
      replacements: terms.replacements.map(({ index, line, totalCents }) => ({
        index,
        name: line.name,
        units: validFinalUnits(line.units) ? line.units : null,
        totalCents,
      })),
      tariffs: terms.tariffs.map(({ sku, rate }) => ({ sku, rate })),
    };
  } catch (error) {
    const { code, detail } = settlementReadError(error);
    logger.warn({
      event: "booking_final_terms_failed",
      bookingRequestId: booking.id,
      code,
      detail,
    });
    return { status: "error" as const, reason: `final_${code}` as const };
  }
}

function settlementReadError(error: unknown): FinalSettlementError {
  if (error instanceof FinalSettlementError) return error;
  if (error instanceof IntegrationSettingsError)
    return new FinalSettlementError("incomplete_configuration");
  if (error instanceof HoldedError) {
    return new FinalSettlementError(
      error.code === "not_found" || error.code === "malformed_response"
        ? "estimate_unverified"
        : "holded_unavailable",
    );
  }
  throw error;
}

/**
 * Opens the post-stay review. A sent final contract can be reopened while no
 * final payment has been applied to it.
 */
export async function startStayReview(command: {
  bookingRequestId: string;
  actorUserId: string;
}): Promise<void> {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${command.bookingRequestId} FOR UPDATE`;
    const booking = await tx.bookingRequest.findUnique({
      where: { id: command.bookingRequestId },
      select: { state: true, finalPaymentOperation: { select: { id: true } } },
    });
    if (!booking) throw new FinalSettlementError("unknown_booking");
    if (booking.finalPaymentOperation) throw new FinalSettlementError("busy");
    if (booking.state !== "CONFIRMED" && booking.state !== "AWAITING_FINAL_PAYMENT") {
      throw new FinalSettlementError("wrong_state");
    }
    await transitionBooking(
      {
        bookingRequestId: command.bookingRequestId,
        to: "REVIEWING_STAY",
        actorUserId: command.actorUserId,
        expectedFrom: booking.state,
      },
      tx,
    );
  });
}

function settlementError(error: unknown): FinalSettlementError {
  if (error instanceof BookingPricingError) {
    if (error.code === "no_balance") return new FinalSettlementError("no_balance");
    if (error.code === "invalid_units") return new FinalSettlementError("invalid_units");
    return new FinalSettlementError("missing_terms");
  }
  throw error;
}

/**
 * Rewrites the original estimate with the stay as it happened and sends it as
 * the final contract. The booking waits for the final payment only once the
 * delivery is accepted, so an unsent contract never asks for money.
 */
export async function sendFinalContract(
  command: {
    bookingRequestId: string;
    actorUserId: string;
    units: number;
    creditDeposit: boolean;
    revision: string;
    tariffSku?: string;
    replacementIndex?: number;
  },
  overrides: { client?: HoldedClient; config?: HoldedConfig } = {},
): Promise<void> {
  const { bookingRequestId } = command;
  const booking = await db.bookingRequest.findUnique({
    where: { id: bookingRequestId },
    include: {
      customer: true,
      payments: { select: { id: true }, take: 1 },
      documents: { where: { type: "ESTIMATE" }, include: { delivery: true } },
    },
  });
  if (!booking) throw new FinalSettlementError("unknown_booking");
  if (booking.state !== "REVIEWING_STAY") throw new FinalSettlementError("wrong_state");
  const estimate = booking.documents[0];
  if (!estimate || booking.advanceCents === null || booking.depositCents === null) {
    throw new FinalSettlementError("missing_terms");
  }
  if (estimate.delivery?.status === "IN_FLIGHT") throw new FinalSettlementError("busy");

  const { config, client, terms } = await (async () => {
    try {
      const { config, secret } = overrides.config
        ? { config: overrides.config, secret: "" }
        : await resolveIntegration("HOLDED");
      const client =
        overrides.client ?? createHoldedClient(secret, undefined, "booking.final-settlement");
      return { config, client, terms: await loadTerms(booking, estimate.holdedId, client, config) };
    } catch (error) {
      throw settlementReadError(error);
    }
  })();
  if (terms.revision !== command.revision) throw new FinalSettlementError("terms_changed");
  const tariff = terms.tariffs.find(({ sku }) => sku === command.tariffSku);
  const replaced =
    terms.match ?? terms.replacements.find(({ index }) => index === command.replacementIndex);
  const selected = terms.match ?? tariff;
  if (
    !selected ||
    (terms.match && (command.tariffSku || command.replacementIndex !== undefined)) ||
    (!replaced && terms.replacements.length > 0)
  ) {
    throw new FinalSettlementError("missing_terms");
  }
  const settlement = (() => {
    try {
      return calculatePayableFinalSettlement({
        units: command.units,
        rate: selected.rate,
        otherLinesCents: terms.subtotalCents - (replaced?.totalCents ?? 0),
        paidAdvanceCents: booking.advanceCents,
        paidDepositCents: booking.depositCents,
        creditDeposit: command.creditDeposit,
      });
    } catch (error) {
      throw settlementError(error);
    }
  })();
  const { advanceServiceId, depositServiceId } = config;
  if (!advanceServiceId || !depositServiceId) {
    throw new FinalSettlementError("incomplete_configuration");
  }
  const { taxIncluded } = terms.remote;
  const [advanceService, depositService] = await Promise.all([
    client.readService(advanceServiceId, { fresh: true }),
    settlement.creditedDepositCents > 0
      ? client.readService(depositServiceId, { fresh: true })
      : null,
  ]).catch((error: unknown) => {
    throw settlementReadError(error);
  });
  if (!advanceService.accountId || (depositService && !depositService.accountId)) {
    throw new FinalSettlementError("incomplete_configuration");
  }
  const description = settlementStayDescription(booking.startDate, booking.endDate, command.units);
  const stayLine = { ...selected.line, units: command.units, description };
  const items = terms.kept.map((entry) =>
    entry.index === replaced?.index ? stayLine : entry.line,
  );
  if (!replaced) items.push(stayLine);
  items.push({
    ...RECEIVED_ADVANCE_LINE,
    serviceId: advanceServiceId,
    accountId: advanceService.accountId,
    units: 1,
    price: taxIncluded
      ? -settlement.paidAdvanceCents / 100
      : -settlement.paidAdvanceCents / (100 + VAT_PERCENT),
    taxes: [`s_iva_${VAT_PERCENT}`],
  });
  if (depositService?.accountId) {
    items.push({
      ...RETURNED_DEPOSIT_LINE,
      serviceId: depositServiceId,
      accountId: depositService.accountId,
      units: 1,
      price: -settlement.creditedDepositCents / 100,
      taxes: ["s_iva_nosujeto"],
    });
  }
  // Holded's PDF design hides the VAT breakdown of tax-exclusive estimates and prints the net
  // amount as "TOTAL", so the settlement is always written with tax-inclusive prices.
  const written = taxIncluded
    ? items
    : items.map((line) => ({
        ...line,
        price: Number(((line.price * (100 + rateOf(line, false).vatPercent)) / 100).toFixed(6)),
      }));
  if (
    written.reduce((sum, line) => sum + settlementLineTotal(rateOf(line, true), line.units), 0) !==
    settlement.balanceCents
  ) {
    throw new FinalSettlementError("estimate_unverified");
  }

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${bookingRequestId} FOR UPDATE`;
    const current = await tx.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      select: {
        state: true,
        updatedAt: true,
        documents: { where: { type: "ESTIMATE" }, include: { delivery: true } },
      },
    });
    const currentEstimate = current?.documents[0];
    if (
      current?.state !== "REVIEWING_STAY" ||
      current.updatedAt.getTime() !== booking.updatedAt.getTime() ||
      currentEstimate?.id !== estimate.id ||
      currentEstimate.holdedId !== estimate.holdedId
    ) {
      throw new FinalSettlementError("terms_changed");
    }
    if (currentEstimate.delivery?.status === "IN_FLIGHT") throw new FinalSettlementError("busy");
    await tx.bookingRequest.update({
      where: { id: bookingRequestId },
      data: {
        finalUnits: command.units,
        depositCredited: command.creditDeposit,
        finalStayTotalCents: settlement.stayTotalCents,
        finalBalanceCents: settlement.balanceCents,
      },
    });
    await tx.bookingOperationEvent.create({
      data: {
        bookingRequestId,
        actorUserId: command.actorUserId,
        type: "STAY_REVIEWED",
        details: {
          units: { before: replaced?.line.units ?? null, after: command.units },
          depositCredited: command.creditDeposit,
          unitPrice: selected.rate.price,
          taxIncluded,
          tariffSku: tariff?.sku ?? null,
          stayTotalCents: settlement.stayTotalCents,
          balanceCents: settlement.balanceCents,
        },
      },
    });
    // The estimate is about to change, so the earlier delivery no longer covers it.
    await tx.holdedDocument.update({ where: { id: estimate.id }, data: { sentAt: null } });
    await tx.documentDelivery.updateMany({
      where: { holdedDocumentId: estimate.id },
      data: { status: "PREPARED", attemptedAt: null, acceptedAt: null, lastFailureCode: null },
    });
  });

  try {
    await client.updateEstimate(estimate.holdedId, {
      description,
      notes: finalSettlementNotes({
        startDate: booking.startDate,
        endDate: booking.endDate,
        units: command.units,
        advanceCents: settlement.paidAdvanceCents,
        creditedDepositCents: settlement.creditedDepositCents,
        balanceCents: settlement.balanceCents,
      }),
      items: written,
      taxIncluded: true,
    });
  } catch (error) {
    if (error instanceof HoldedError && error.code === "invalid_request") {
      // The lines carry no customer data, and Holded does not name the rejected field.
      const sent = written.map(({ name, serviceId, accountId, units, price, discount, taxes }) => ({
        name,
        serviceId,
        accountId,
        units,
        price,
        discount,
        taxes,
      }));
      throw new FinalSettlementError(
        "estimate_rejected",
        `holded_${error.code}: ${error.message}; items=${JSON.stringify(sent)}`,
      );
    }
    throw error;
  }
  const updated = await client.getEstimate(estimate.holdedId, { fresh: true });
  if (
    !updated ||
    updated.id !== estimate.holdedId ||
    updated.contactId !== terms.contactId ||
    updated.totalCents !== settlement.balanceCents
  ) {
    throw new FinalSettlementError("estimate_unverified");
  }
  if (updated.draft === true || updated.status?.trim().toLowerCase() === "draft") {
    await client.approveEstimate(estimate.holdedId);
    await recordBookingOperation(bookingRequestId, "ESTIMATE_APPROVED");
  }
  await db.holdedDocument.update({
    where: { id: estimate.id },
    data: { totalCents: settlement.balanceCents },
  });
  await recordBookingOperation(bookingRequestId, "ESTIMATE_UPDATED");

  let outcome: "accepted" | "unknown";
  try {
    outcome = await prepareAndDeliverEstimate(bookingRequestId, estimate.id, client, config);
  } catch {
    throw new FinalSettlementError("delivery_failed");
  }
  if (outcome !== "accepted") throw new FinalSettlementError("delivery_unknown");

  await transitionBooking({
    bookingRequestId,
    to: "AWAITING_FINAL_PAYMENT",
    actorUserId: command.actorUserId,
    expectedFrom: "REVIEWING_STAY",
  });
  logger.info(
    { event: "booking_final_contract_sent", bookingRequestId, units: settlement.units },
    "final contract sent",
  );
}
