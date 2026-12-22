import "server-only";

import type { BoardType } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { createHoldedClient, HoldedError, type HoldedClient } from "@/lib/holded/client";
import { logger } from "@/lib/logger";
import {
  classifySettlementLines,
  documentLineRate,
  resolveServiceSku,
  settlementLineTotal,
  VAT_PERCENT,
} from "@/modules/booking/services/pricing";
import {
  IntegrationSettingsError,
  normalizeTaxId,
  resolveIntegration,
  type HoldedConfig,
} from "@/modules/booking/services/settings";
import {
  selectStayService,
  stayRateRevision,
  stayRateSchema,
  type StayRate,
} from "@/modules/booking/stay-rate";
import {
  ADVANCE_LINE,
  DEPOSIT_LINE,
  RECEIVED_ADVANCE_LINE,
  RETURNED_DEPOSIT_LINE,
} from "@/modules/booking/wording";

export class StayRateError extends Error {
  constructor(
    readonly code:
      | "stay_rate_required"
      | "stay_rate_unavailable"
      | "stay_rate_changed"
      | "stay_rate_estimate_unverified",
  ) {
    super(code);
    this.name = "StayRateError";
  }
}

type StayInput = { boardType: BoardType; headcount: number };
type RateCustomer = { taxId: string; negotiatedServiceId: string | null };

function serviceFor(stay: StayInput, customer: RateCustomer, config: HoldedConfig) {
  const negotiated = config.negotiatedTaxIds.some(
    (taxId) => normalizeTaxId(taxId) === normalizeTaxId(customer.taxId),
  );
  const serviceId = selectStayService(
    resolveServiceSku(stay.boardType, stay.headcount),
    config.serviceIdsBySku,
    customer.negotiatedServiceId,
    negotiated ? config.negotiatedServiceId : undefined,
  );
  if (!serviceId) throw new StayRateError("stay_rate_unavailable");
  return serviceId;
}

async function connect() {
  const { config, secret } = await resolveIntegration("HOLDED");
  return { config, client: createHoldedClient(secret, undefined, "booking.quoting") };
}

async function catalogueRate(
  client: HoldedClient,
  serviceId: string,
  source: "intake" | "confirmed",
): Promise<StayRate> {
  const { price, accountId, name } = await client.readService(serviceId, { fresh: true });
  if (price === undefined || !accountId || price <= 0)
    throw new StayRateError("stay_rate_unavailable");
  return {
    serviceId,
    accountId,
    label: name ?? null,
    price: String(price),
    taxIncluded: false,
    taxes: [`s_iva_${VAT_PERCENT}`],
    discount: 0,
    source,
    capturedAt: new Date().toISOString(),
  };
}

function knownFailure(
  error: unknown,
): error is HoldedError | IntegrationSettingsError | StayRateError {
  return (
    error instanceof HoldedError ||
    error instanceof IntegrationSettingsError ||
    error instanceof StayRateError
  );
}

/** Reuse one read per tariff during an intake run, including failed reads. */
export function intakeRateReader() {
  let connection: ReturnType<typeof connect> | undefined;
  const rates = new Map<string, Promise<StayRate>>();
  return async (stay: StayInput, customer: RateCustomer, entryId: string) => {
    try {
      const { config, client } = await (connection ??= connect());
      const id = serviceFor(stay, customer, config);
      let reading = rates.get(id);
      if (!reading) {
        reading = catalogueRate(client, id, "intake");
        rates.set(id, reading);
      }
      return await reading;
    } catch (error) {
      if (!knownFailure(error)) throw error;
      logger.warn(
        { event: "booking_intake_rate_unavailable", entryId, code: error.code },
        "booking needs rate review",
      );
      return undefined;
    }
  };
}

export function requireStayRate(stored: unknown): StayRate {
  if (stored === null || stored === undefined) throw new StayRateError("stay_rate_required");
  const parsed = stayRateSchema.safeParse(stored);
  if (!parsed.success) throw new StayRateError("stay_rate_unavailable");
  return parsed.data;
}

type ReviewBooking = StayInput & {
  id: string;
  updatedAt: Date;
  customer: RateCustomer;
};

async function readReview(booking: ReviewBooking) {
  try {
    const { config, client } = await connect();
    const rate = await catalogueRate(
      client,
      serviceFor(booking, booking.customer, config),
      "confirmed",
    );
    return { rate, revision: stayRateRevision(booking, rate) };
  } catch (error) {
    if (!knownFailure(error)) throw error;
    logger.warn({
      event: "booking_rate_review_unavailable",
      bookingRequestId: booking.id,
      code: error.code,
    });
    throw new StayRateError("stay_rate_unavailable");
  }
}

export async function getStayRateReview(booking: ReviewBooking) {
  try {
    const { rate, revision } = await readReview(booking);
    return { status: "ready" as const, label: rate.label, price: Number(rate.price), revision };
  } catch (error) {
    if (!(error instanceof StayRateError)) throw error;
    return { status: "unavailable" as const };
  }
}

const reviewSelect = {
  id: true,
  updatedAt: true,
  state: true,
  stayRate: true,
  headcount: true,
  boardType: true,
  customer: { select: { taxId: true, negotiatedServiceId: true } },
  documents: { where: { type: "ESTIMATE" as const }, select: { id: true }, take: 1 },
};

export async function confirmStayRate(id: string, revision: string, actorUserId: string) {
  const booking = await db.bookingRequest.findUnique({ where: { id }, select: reviewSelect });
  if (
    !booking ||
    booking.stayRate !== null ||
    booking.documents.length ||
    (booking.state !== "IN_REVIEW" && booking.state !== "AWAITING_PAYMENT")
  ) {
    throw new StayRateError("stay_rate_changed");
  }
  const review = await readReview(booking);
  if (revision !== review.revision) throw new StayRateError("stay_rate_changed");
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BookingRequest" WHERE "id" = ${id} FOR UPDATE`;
    const current = await tx.bookingRequest.findUnique({ where: { id }, select: reviewSelect });
    if (
      !current ||
      current.stayRate !== null ||
      current.documents.length ||
      current.state !== booking.state ||
      current.updatedAt.getTime() !== booking.updatedAt.getTime() ||
      current.customer.taxId !== booking.customer.taxId ||
      current.customer.negotiatedServiceId !== booking.customer.negotiatedServiceId
    ) {
      throw new StayRateError("stay_rate_changed");
    }
    await tx.bookingRequest.update({ where: { id }, data: { stayRate: review.rate } });
    await tx.bookingOperationEvent.create({
      data: {
        bookingRequestId: id,
        actorUserId,
        type: "STAY_RATE_CONFIRMED",
        details: review.rate,
      },
    });
  });
}

export async function readEstimateStay(
  client: HoldedClient,
  config: HoldedConfig,
  estimateId: string,
  contactId: string,
  negotiatedServiceId: string | null,
  frozen?: StayRate | null,
) {
  const remote = await client.readEstimateDetail(estimateId);
  if (remote.id !== estimateId || remote.contactId !== contactId) {
    throw new StayRateError("stay_rate_estimate_unverified");
  }
  const entries = remote.items.map((line) => {
    const rate = documentLineRate(line, remote.taxIncluded);
    if (!rate) throw new StayRateError("stay_rate_estimate_unverified");
    return { line, rate, total: settlementLineTotal(rate, line.units) };
  });
  const stayIds = new Set([
    ...Object.values(config.serviceIdsBySku),
    ...[config.negotiatedServiceId, negotiatedServiceId, frozen?.serviceId].filter(
      (id): id is string => Boolean(id),
    ),
  ]);
  const { kept, match } = classifySettlementLines(
    entries,
    stayIds,
    [config.advanceServiceId, config.depositServiceId].filter((id): id is string => Boolean(id)),
    [ADVANCE_LINE.name, DEPOSIT_LINE.name, RECEIVED_ADVANCE_LINE.name, RETURNED_DEPOSIT_LINE.name],
    frozen?.label ? [frozen.label] : [],
  );
  if (!match || entries.reduce((sum, entry) => sum + entry.total, 0) !== remote.totalCents) {
    throw new StayRateError("stay_rate_estimate_unverified");
  }
  return { remote, kept, match };
}

export async function captureEstimateStayRate(
  client: HoldedClient,
  config: HoldedConfig,
  estimateId: string,
  contactId: string,
): Promise<StayRate | undefined> {
  try {
    const { remote, match } = await readEstimateStay(client, config, estimateId, contactId, null);
    if (!match.line.accountId) throw new StayRateError("stay_rate_estimate_unverified");
    return {
      source: "estimate",
      estimateId,
      capturedAt: new Date().toISOString(),
      serviceId: match.line.serviceId ?? null,
      accountId: match.line.accountId,
      label: match.line.name ?? null,
      price: String(match.line.price),
      taxes: match.line.taxes ?? [],
      discount: match.rate.discount,
      taxIncluded: remote.taxIncluded,
    };
  } catch (error) {
    if (!knownFailure(error)) throw error;
    logger.warn({ event: "booking_imported_estimate_rate_unavailable", code: error.code });
    return undefined;
  }
}
