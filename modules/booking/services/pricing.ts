import type { BoardType } from "@/generated/prisma/enums";

/** The house never bills fewer places than this, whatever the group size. */
export const BILLABLE_HEADCOUNT_FLOOR = 30;

/** Share of the stay total payable up front to confirm a booking. */
export const ADVANCE_NUMERATOR = 3;
export const ADVANCE_DENOMINATOR = 10;

/** VAT rate applied to accommodation, as a percentage. */
export const VAT_PERCENT = 10;

export type HeadcountBand = "30" | "40" | "60" | "80";

const BOARD_TYPE_PREFIX: Readonly<Record<BoardType, string>> = {
  SELF_CATERING: "dc",
  FULL_BOARD: "pc",
};

export class BookingPricingError extends Error {
  constructor(
    readonly code:
      | "invalid_stay"
      | "invalid_headcount"
      | "invalid_units"
      | "invalid_unit_price"
      | "invalid_total"
      | "invalid_deposit"
      | "invalid_paid_advance"
      | "no_balance",
    message: string,
  ) {
    super(message);
    this.name = "BookingPricingError";
  }
}

/**
 * Nights between two calendar dates.
 *
 * Both arguments are calendar dates at UTC midnight, as stored by `@db.Date`.
 * The arithmetic reads UTC components on purpose: UTC has no daylight saving,
 * so a stay across a clock change cannot yield a fractional count the way the
 * retired workflow's millisecond subtraction did.
 */
export function countNights(startDate: Date, endDate: Date): number {
  const start = Date.UTC(
    startDate.getUTCFullYear(),
    startDate.getUTCMonth(),
    startDate.getUTCDate(),
  );
  const end = Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate());

  const nights = (end - start) / 86_400_000;

  if (!Number.isInteger(nights) || nights < 1) {
    throw new BookingPricingError(
      "invalid_stay",
      "A stay must end at least one night after it starts",
    );
  }

  return nights;
}

export function billableHeadcount(headcount: number): number {
  if (!Number.isInteger(headcount) || headcount < 1) {
    throw new BookingPricingError("invalid_headcount", "Headcount must be a positive whole number");
  }
  return Math.max(headcount, BILLABLE_HEADCOUNT_FLOOR);
}

/**
 * Rate band. Derived from the submitted headcount rather than the billable one;
 * they only differ below the floor, which lands in the lowest band either way.
 */
export function resolveHeadcountBand(headcount: number): HeadcountBand {
  billableHeadcount(headcount);
  if (headcount <= 39) return "30";
  if (headcount <= 59) return "40";
  if (headcount <= 79) return "60";
  return "80";
}

export function resolveServiceSku(boardType: BoardType, headcount: number): string {
  return `${BOARD_TYPE_PREFIX[boardType]}${resolveHeadcountBand(headcount)}`;
}

export interface StayQuoteInput {
  headcount: number;
  startDate: Date;
  endDate: Date;
  rate: SettlementRate;
  otherLinesCents?: number;
  /** Refundable deposit price, read from its configured Holded service. */
  depositCents: number;
}

export interface StayQuote {
  nights: number;
  billableHeadcount: number;
  /** Person-nights actually billed. */
  units: number;
  unitPriceCents: number;
  stayTotalCents: number;
  advanceCents: number;
  depositCents: number;
  /** What the customer must transfer to confirm: advance plus deposit. */
  amountToConfirmCents: number;
}

export interface ConfirmationAmounts {
  advanceCents: number;
  depositCents: number;
  amountToConfirmCents: number;
}

export function calculateConfirmationAmounts(
  totalCents: number,
  depositCents: number,
): ConfirmationAmounts {
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    throw new BookingPricingError(
      "invalid_total",
      "The estimate total must be a non-negative whole number of cents",
    );
  }
  if (!Number.isSafeInteger(depositCents) || depositCents < 0) {
    throw new BookingPricingError(
      "invalid_deposit",
      "The deposit must be a non-negative whole number of cents",
    );
  }

  const advanceCents = Math.round((totalCents * ADVANCE_NUMERATOR) / ADVANCE_DENOMINATOR);

  return {
    advanceCents,
    depositCents,
    amountToConfirmCents: advanceCents + depositCents,
  };
}

/**
 * Prices a stay in integer cents. Every division rounds explicitly here rather
 * than leaving a repeating decimal for the accounting system to interpret.
 */
export function quoteStay(input: StayQuoteInput): StayQuote {
  if (!Number.isFinite(input.rate.price) || input.rate.price <= 0) {
    throw new BookingPricingError("invalid_unit_price", "A positive unit price is required");
  }

  const nights = countNights(input.startDate, input.endDate);
  const billable = billableHeadcount(input.headcount);
  const units = nights * billable;
  const stayTotalCents = settlementLineTotal(input.rate, units) + (input.otherLinesCents ?? 0);
  const confirmation = calculateConfirmationAmounts(stayTotalCents, input.depositCents);

  return {
    nights,
    billableHeadcount: billable,
    units,
    unitPriceCents: grossUnitPriceCents(input.rate),
    stayTotalCents,
    ...confirmation,
  };
}

export const MAX_FINAL_UNITS = 1_000_000;

export function validFinalUnits(units: number): boolean {
  return Number.isSafeInteger(units) && units > 0 && units <= MAX_FINAL_UNITS;
}

export function classifySettlementLines<
  T extends { line: { serviceId?: string; name?: string; price: number; units: number } },
>(
  entries: T[],
  stayServiceIds: ReadonlySet<string>,
  deductionServiceIds: readonly string[],
  deductionNames: readonly string[],
  stayNames: readonly string[] = [],
) {
  const kept = entries.filter(
    ({ line }) =>
      !(
        line.price < 0 &&
        (deductionNames.includes(line.name?.trim() ?? "") ||
          (line.serviceId !== undefined && deductionServiceIds.includes(line.serviceId)))
      ),
  );
  const candidates = kept.filter(
    ({ line }) =>
      line.price > 0 &&
      (line.serviceId === undefined || !deductionServiceIds.includes(line.serviceId)),
  );
  const matches = candidates.filter(
    ({ line }) =>
      (line.serviceId !== undefined && stayServiceIds.has(line.serviceId)) ||
      stayNames.includes(line.name?.trim() ?? "") ||
      /^(?:pensió completa|pens[ií][oó]n completa|dret de cuina|derecho de cocina|full board|self.catering)\b/iu.test(
        line.name?.trim() ?? "",
      ),
  );
  return {
    kept,
    match: matches.length === 1 && validFinalUnits(matches[0].line.units) ? matches[0] : null,
    replacements: matches.length > 0 ? matches : candidates,
  };
}

export interface SettlementRate {
  price: number;
  vatPercent: number;
  discount: number;
  taxIncluded: boolean;
}

export function documentLineRate(
  line: { price: number; taxes?: string[]; discount?: number },
  taxIncluded: boolean,
): SettlementRate | null {
  const taxes = line.taxes ?? [];
  const vat = taxes[0]?.match(/^s_iva_(\d{1,2})$/u);
  const discount = line.discount ?? 0;
  if (
    taxes.length > 1 ||
    (taxes.length === 1 && !vat && taxes[0] !== "s_iva_nosujeto") ||
    discount < 0 ||
    discount > 100
  )
    return null;
  return { price: line.price, vatPercent: vat ? Number(vat[1]) : 0, discount, taxIncluded };
}

function roundCents(amount: number): number {
  const scaled = Math.abs(amount) * 100;
  return Math.sign(amount) * Math.round(scaled + Number.EPSILON * scaled);
}

export function grossUnitPriceCents(rate: SettlementRate): number {
  const amount = rate.price * (1 - rate.discount / 100);
  return roundCents(rate.taxIncluded ? amount : amount * (1 + rate.vatPercent / 100));
}

/** Holded keeps more precision than the PDF displays. Round the line base and VAT, not the unit. */
export function settlementLineTotal(rate: SettlementRate, units: number): number {
  const amount = units * rate.price * (1 - rate.discount / 100);
  if (rate.taxIncluded) return roundCents(amount);
  const netCents = roundCents(amount);
  return netCents + roundCents((netCents * rate.vatPercent) / 10_000);
}

/**
 * Holded's API rounds line prices to cents while the document keeps more precision (30.9092 is
 * read as 30.91). With a single taxed line, its net unit price is recovered from the document
 * subtotal; callers must still check the result against Holded's total.
 */
export function preciseNetLines<
  T extends { price: number; units: number; taxes?: string[]; discount?: number },
>(lines: readonly T[], subtotalCents: number | null): T[] | null {
  if (subtotalCents === null || lines.some((line) => line.discount)) return null;
  const taxed = lines.filter((line) => line.taxes?.some((tax) => /^s_iva_[1-9]\d?$/u.test(tax)));
  if (taxed.length !== 1 || taxed[0].units <= 0) return null;
  const otherCents = lines
    .filter((line) => line !== taxed[0])
    .reduce((sum, line) => sum + roundCents(line.units * line.price), 0);
  const price = Number(((subtotalCents - otherCents) / 100 / taxed[0].units).toFixed(6));
  if (!(price > 0) || Math.abs(price - taxed[0].price) >= 0.01) return null;
  return lines.map((line) => (line === taxed[0] ? { ...line, price } : line));
}

export interface FinalSettlementInput {
  units: number;
  rate: SettlementRate;
  otherLinesCents: number;
  paidAdvanceCents: number;
  paidDepositCents: number;
  creditDeposit: boolean;
}

export function calculateFinalSettlement(input: FinalSettlementInput) {
  if (!validFinalUnits(input.units)) {
    throw new BookingPricingError("invalid_units", "Stay units must be a positive whole number");
  }
  if (!Number.isFinite(input.rate.price) || input.rate.price <= 0) {
    throw new BookingPricingError(
      "invalid_unit_price",
      "A verified original unit price is required",
    );
  }
  if (!Number.isSafeInteger(input.paidAdvanceCents) || input.paidAdvanceCents <= 0) {
    throw new BookingPricingError("invalid_paid_advance", "A verified advance payment is required");
  }
  if (!Number.isSafeInteger(input.paidDepositCents) || input.paidDepositCents < 0) {
    throw new BookingPricingError(
      "invalid_deposit",
      "The paid deposit must be a non-negative whole number of cents",
    );
  }

  const { units } = input;
  const stayTotalCents = settlementLineTotal(input.rate, units) + input.otherLinesCents;
  const creditedDepositCents = input.creditDeposit ? input.paidDepositCents : 0;
  const balanceCents = stayTotalCents - input.paidAdvanceCents - creditedDepositCents;
  if (!Number.isSafeInteger(stayTotalCents) || !Number.isSafeInteger(balanceCents)) {
    throw new BookingPricingError(
      "invalid_total",
      "The final balance is outside the supported range",
    );
  }

  return {
    units,
    stayTotalCents,
    paidAdvanceCents: input.paidAdvanceCents,
    creditedDepositCents,
    balanceCents,
  };
}

/**
 * The final contract only exists to collect a remaining balance; a zero or
 * negative one is a refund and stays with the operator.
 */
export function calculatePayableFinalSettlement(input: FinalSettlementInput) {
  const settlement = calculateFinalSettlement(input);
  if (settlement.balanceCents <= 0) {
    throw new BookingPricingError("no_balance", "The final settlement has no balance to collect");
  }
  return settlement;
}
