import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";

import {
  executeProviderRequest,
  nativeProviderHttpClient,
  serializeProviderJson,
  type ProviderHttpOutcome,
} from "@/lib/email/http";
import type { ProviderHttpClient } from "@/lib/email/types";
import { logger } from "@/lib/logger";
import {
  HOLDED_REQUEST_TIMEOUT_MS,
  HOLDED_RESPONSE_LIMIT_BYTES,
  HOLDED_TREASURY_PAGE_LIMIT,
  holdedBankMovementPageSchema,
  holdedProviderIdSchema,
  holdedTreasuryAccountPageSchema,
  nonFutureBankDateSchema,
  type HoldedBankMovementPayload,
  type HoldedTreasuryAccount,
} from "@/modules/banking/schema";

/**
 * v1 rejects keys issued today with `{"status":0,"info":"Invalid key"}`, so the
 * whole client speaks v2. Holded documents v1 as archived for existing work.
 */
export const HOLDED_BASE_URL = "https://api.holded.com/api/v2";
export const HOLDED_TIMEOUT_MS = HOLDED_REQUEST_TIMEOUT_MS;

const holdedCallerSchema = z.enum([
  "unknown",
  "banking.accounts",
  "banking.synchronization",
  "banking.payment",
  "banking.final-payment",
  "booking.integration-test",
  "booking.contacts",
  "booking.contracts",
  "booking.final-settlement",
  "booking.quoting",
  "booking.reserve-invoice",
  "booking.settings",
]);

export type HoldedCaller = z.infer<typeof holdedCallerSchema>;

function holdedEndpointTemplate(logicalUrl: string): string {
  const pathname = new URL(logicalUrl).pathname.replace(/^\/api\/v2/u, "");
  const routes: [RegExp, string][] = [
    [/^\/services$/u, "/services"],
    [/^\/services\/[^/]+$/u, "/services/:id"],
    [/^\/sales-channels$/u, "/sales-channels"],
    [/^\/payment-methods$/u, "/payment-methods"],
    [/^\/treasury\/accounts$/u, "/treasury/accounts"],
    [/^\/treasury\/accounts\/[^/]+\/bank-movements$/u, "/treasury/accounts/:id/bank-movements"],
    [
      /^\/treasury\/accounts\/[^/]+\/bank-movements\/[^/]+\/reconcile$/u,
      "/treasury/accounts/:id/bank-movements/:id/reconcile",
    ],
    [/^\/documents\/convert$/u, "/documents/convert"],
    [/^\/invoices\/[^/]+\/payments$/u, "/invoices/:id/payments"],
    [/^\/contacts$/u, "/contacts"],
    [/^\/contacts\/[^/]+$/u, "/contacts/:id"],
    [/^\/estimates$/u, "/estimates"],
    [/^\/estimates\/[^/]+$/u, "/estimates/:id"],
    [/^\/estimates\/[^/]+\/approve$/u, "/estimates/:id/approve"],
    [/^\/estimates\/[^/]+\/send$/u, "/estimates/:id/send"],
    [/^\/invoices$/u, "/invoices"],
    [/^\/invoices\/[^/]+$/u, "/invoices/:id"],
    [/^\/invoices\/[^/]+\/approve$/u, "/invoices/:id/approve"],
    [/^\/invoices\/[^/]+\/send$/u, "/invoices/:id/send"],
    [/^\/numbering-series\/(estimate|invoice)$/u, "/numbering-series/:type"],
  ];
  return routes.find(([pattern]) => pattern.test(pathname))?.[1] ?? "/unknown";
}

/** Every document already in the account carries tax-inclusive line prices. */
const TAX_INCLUDED = true;
export const HOLDED_MAX_CATALOGUE_PAGES = 20;
export const HOLDED_CATALOGUE_PAGE_SIZE = 100;
/** A catalogue listing runs past 100 kB, well beyond the email default. */
export const HOLDED_CATALOGUE_RESPONSE_LIMIT_BYTES = 4_194_304;
const HOLDED_CATALOGUE_CACHE_MS = 60 * 60 * 1_000;
const HOLDED_DOCUMENT_READ_CACHE_MS = 15 * 60 * 1_000;
const HOLDED_REFERENCE_CACHE_MS = 60 * 60 * 1_000;
const HOLDED_READ_CACHE_MAX_ENTRIES = 128;

interface HoldedReadCacheEntry {
  expiresAt: number;
  promise: Promise<unknown>;
  pending: boolean;
}

export interface HoldedReadOptions {
  fresh?: boolean;
}

const holdedCacheGlobal = globalThis as typeof globalThis & {
  __bereiusHoldedReadCache?: Map<string, HoldedReadCacheEntry>;
  __bereiusHoldedTransportIds?: WeakMap<ProviderHttpClient, number>;
  __bereiusHoldedNextTransportId?: number;
};
const holdedReadCache =
  holdedCacheGlobal.__bereiusHoldedReadCache ?? new Map<string, HoldedReadCacheEntry>();
holdedCacheGlobal.__bereiusHoldedReadCache = holdedReadCache;
const holdedTransportIds =
  holdedCacheGlobal.__bereiusHoldedTransportIds ?? new WeakMap<ProviderHttpClient, number>();
holdedCacheGlobal.__bereiusHoldedTransportIds = holdedTransportIds;

function cacheTransportScope(httpClient: ProviderHttpClient): string {
  if (httpClient === nativeProviderHttpClient) return "native";

  const existing = holdedTransportIds.get(httpClient);
  if (existing !== undefined) return String(existing);

  const next = (holdedCacheGlobal.__bereiusHoldedNextTransportId ?? 0) + 1;
  holdedCacheGlobal.__bereiusHoldedNextTransportId = next;
  holdedTransportIds.set(httpClient, next);
  return String(next);
}

function cachedHoldedRead<T>(
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
  options: HoldedReadOptions = {},
): Promise<T> {
  const now = Date.now();
  const cached = holdedReadCache.get(key);
  if (cached?.pending || (!options.fresh && cached && cached.expiresAt > now)) {
    holdedReadCache.delete(key);
    holdedReadCache.set(key, cached);
    return cached.promise as Promise<T>;
  }
  if (cached) holdedReadCache.delete(key);

  while (holdedReadCache.size >= HOLDED_READ_CACHE_MAX_ENTRIES) {
    const oldestKey = holdedReadCache.keys().next().value;
    if (oldestKey === undefined) break;
    holdedReadCache.delete(oldestKey);
  }

  const promise = load();
  const entry = { expiresAt: now + ttlMs, promise, pending: true };
  holdedReadCache.set(key, entry);
  void promise.then(
    () => {
      entry.pending = false;
    },
    () => {
      if (holdedReadCache.get(key) === entry) holdedReadCache.delete(key);
    },
  );
  return promise;
}

function invalidateCachedHoldedReads(keyPrefix: string): void {
  for (const key of holdedReadCache.keys()) {
    if (key.startsWith(keyPrefix)) holdedReadCache.delete(key);
  }
}

/**
 * A document line's `account` holds a sales channel id, not a ledger account
 * id: the channel is what Holded maps onto a chart-of-accounts number.
 */
export const HOLDED_CATALOGUE_RESOURCES = [
  "services",
  "sales-channels",
  "payment-methods",
] as const;

export type HoldedCatalogueResource = (typeof HOLDED_CATALOGUE_RESOURCES)[number];

/** Holded keeps one numbering sequence per document type. */
export const HOLDED_NUMBERING_TYPES = ["estimate", "invoice"] as const;

export type HoldedNumberingType = (typeof HOLDED_NUMBERING_TYPES)[number];

export class HoldedError extends Error {
  constructor(
    readonly code:
      | "unauthorized"
      | "not_found"
      | "rate_limited"
      | "unavailable"
      | "invalid_request"
      | "malformed_response"
      | "response_too_large",
    message: string,
  ) {
    super(message);
    this.name = "HoldedError";
  }
}

export class HoldedDeliveryError extends HoldedError {
  constructor(
    code: HoldedError["code"],
    readonly deliveryOutcome: "definitive_failure" | "unknown",
    message: string,
  ) {
    super(code, message);
    this.name = "HoldedDeliveryError";
  }
}

export class HoldedCreationError extends HoldedError {
  constructor(
    code: HoldedError["code"],
    readonly creationOutcome: "definitive_failure" | "unknown",
    message: string,
  ) {
    super(code, message);
    this.name = "HoldedCreationError";
  }
}

export class HoldedMutationError extends HoldedError {
  constructor(
    code: HoldedError["code"],
    readonly outcome: "definitive_failure" | "unknown",
  ) {
    super(code, "Holded payment operation failed");
    this.name = "HoldedMutationError";
  }
}

const contactSchema = z
  .object({
    id: z.string().min(1),
    custom_id: z.string().nullish(),
    name: z.string().nullish(),
    code: z.string().nullish(),
    vat_number: z.string().nullish(),
    trade_name: z.string().nullish(),
    is_person: z.boolean().optional(),
    email: z.string().nullish(),
    phone: z.string().nullish(),
    mobile: z.string().nullish(),
    website: z.string().nullish(),
    type: z.enum(["client", "debtor", "supplier", "creditor", "lead"]).nullish(),
    iban: z.string().nullish(),
    swift: z.string().nullish(),
    sepa_ref: z.string().nullish(),
    tags: z.array(z.string()).nullish(),
    bill_address: z
      .object({
        address: z.string().nullish(),
        city: z.string().nullish(),
        province: z.string().nullish(),
        postal_code: z.string().nullish(),
        country: z.string().nullish(),
        country_code: z.string().nullish(),
        info: z.string().nullish(),
      })
      .nullish(),
    client_record: z.object({ num: z.number().int(), name: z.string().optional() }).nullish(),
    supplier_record: z.object({ num: z.number().int(), name: z.string().optional() }).nullish(),
    defaults: z
      .object({
        sales_channel: z.string().nullish(),
        expenses_account: z.string().nullish(),
        due_days: z.number().int().nullish(),
        payment_day: z.number().int().nullish(),
        payment_method: z.string().nullish(),
        discount: z.number().nullish(),
        language: z.string().nullish(),
        currency: z.string().nullish(),
        sales_tax: z.array(z.string()).nullish(),
        purchases_tax: z.array(z.string()).nullish(),
        numbering_series: z
          .object({
            invoice: z.string().nullish(),
            receipt: z.string().nullish(),
            salesorder: z.string().nullish(),
            estimate: z.string().nullish(),
            order: z.string().nullish(),
            proform: z.string().nullish(),
            waybill: z.string().nullish(),
          })
          .nullish(),
      })
      .nullish(),
    contact_persons: z
      .array(
        z
          .object({
            person_id: z.string().min(1),
            name: z.string().nullish(),
            job: z.string().nullish(),
            phone: z.string().nullish(),
            email: z.string().nullish(),
            send_documents_by_default: z.boolean().optional(),
          })
          .catchall(z.unknown()),
      )
      .nullish(),
    custom_fields: z.array(z.object({ field: z.string().min(1), value: z.unknown() })).nullish(),
  })
  .catchall(z.unknown());

const delegateCodeSuffixSchema = z.string().regex(/^[1-9]\d*:[1-9]\d*$/u);
export type HoldedFiscalContact = z.infer<typeof contactSchema>;
const delegateEmailSchema = z.email().max(320);

const contactPageSchema = z
  .object({
    items: z.array(contactSchema),
    has_more: z.boolean().optional(),
    cursor: z.string().nullish(),
  })
  .catchall(z.unknown());

const delegateContactPageSchema = z
  .object({
    items: z.array(z.unknown()),
    has_more: z.boolean().optional(),
    cursor: z.string().nullish(),
  })
  .catchall(z.unknown());

const estimateSummarySchema = z
  .object({
    id: z.string().min(1),
    document_number: z.string().nullish(),
    description: z.string().nullish(),
    date: z.string().nullish(),
    total: z.union([z.string(), z.number()]).nullish(),
    status: z.string().nullish(),
    contact_id: z.string().nullish(),
    contact_name: z.string().nullish(),
    draft: z.boolean().nullish(),
    from: z.object({ id: z.string(), doc_type: z.string() }).catchall(z.unknown()).nullish(),
  })
  .catchall(z.unknown());

const estimatePageSchema = z
  .object({
    items: z.array(estimateSummarySchema),
    has_more: z.boolean().optional(),
    cursor: z.string().nullish(),
  })
  .catchall(z.unknown());

const invoiceLineSchema = z
  .object({
    name: z.string().nullish(),
    description: z.string().nullish(),
    service_id: z.string().min(1).nullish(),
    units: z.union([z.string(), z.number()]),
    price: z.union([z.string(), z.number()]),
    taxes: z.array(z.string()),
    account: z.string().min(1).nullish(),
  })
  .catchall(z.unknown());

const invoiceSchema = z
  .object({
    id: z.string().min(1),
    document_number: z.string().nullish(),
    date: z.string().nullish(),
    due_date: z.string().nullish(),
    total: z.union([z.string(), z.number()]),
    status: z.string().nullish(),
    contact_id: z.string().nullish(),
    // Production invoices omit this flag; their line prices exclude tax.
    tax_included: z.boolean().optional(),
    lines: z.array(invoiceLineSchema),
  })
  .catchall(z.unknown());

function toContact(raw: z.infer<typeof contactSchema>): HoldedContact {
  return {
    id: raw.id,
    name: raw.name?.trim() || "",
    taxId: raw.code?.trim() || null,
    email: raw.email?.trim() || null,
    phone: raw.phone?.trim() || raw.mobile?.trim() || null,
    addressLine: raw.bill_address?.address?.trim() || null,
    city: raw.bill_address?.city?.trim() || null,
    province: raw.bill_address?.province?.trim() || null,
    postalCode: raw.bill_address?.postal_code?.trim() || null,
    country: raw.bill_address?.country?.trim() || null,
  };
}

function toEstimate(raw: z.infer<typeof estimateSummarySchema>): HoldedEstimateSummary {
  const total = parseDecimal(raw.total ?? undefined);

  return {
    id: raw.id,
    number: raw.document_number?.trim() || null,
    description: raw.description?.trim() || null,
    date: raw.date ?? null,
    totalCents: total === null ? null : Math.round(total * 100),
    status: raw.status ?? null,
    contactId: raw.contact_id ?? null,
    contactName: raw.contact_name?.trim() || null,
    draft: raw.draft ?? null,
    // Undefined when the payload omits the field, so callers can tell "no source" from "unknown".
    source:
      raw.from === undefined
        ? undefined
        : raw.from && { id: raw.from.id, docType: raw.from.doc_type },
  };
}

const serviceSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().nullish(),
    // Reads return money as a decimal string; converted to cents here so no
    // float reaches the pricing engine.
    price: z.union([z.string(), z.number()]).optional(),
    // Named after the sales-channel screen, but it holds a chart-of-accounts id.
    sales_channel_id: z.string().min(1).nullish(),
  })
  .catchall(z.unknown());

/** Creates answer with the identifier alone; the number needs a second read. */
const createdSchema = z.object({ id: z.string().min(1) }).catchall(z.unknown());

const documentSchema = z
  .object({
    id: z.string().min(1),
    document_number: z.string().nullish(),
  })
  .catchall(z.unknown());

export interface HoldedContactInput {
  name: string;
  code: string;
  email: string;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  province?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

export interface HoldedDocumentLine {
  name?: string;
  description?: string;
  serviceId?: string;
  units: number;
  /** Unit price as the account keeps them: tax included. */
  price: number;
  taxes?: string[];
  discount?: number;
  /**
   * Chart-of-accounts id. Sent on every line because `PUT /estimates/{id}`
   * drops `service_id`, so a replaced line cannot inherit it from the service.
   */
  accountId?: string;
}

export interface HoldedService {
  priceCents: number;
  price?: number;
  name?: string;
  accountId: string | null;
}

export interface HoldedEstimateDetail {
  id: string;
  number: string | null;
  contactId: string;
  totalCents: number;
  /** Net amount before tax; line prices are rounded to cents, the subtotal is not. */
  subtotalCents: number | null;
  taxIncluded: boolean;
  items: HoldedDocumentLine[];
}

export interface HoldedDocumentInput {
  contactId: string;
  description: string;
  notes: string;
  language: string;
  paymentMethodId?: string;
  /** Without a series the document is created unnumbered and stays a draft. */
  numberingSeriesId?: string;
  items: HoldedDocumentLine[];
}

export interface HoldedInvoiceInput extends HoldedDocumentInput {
  date: Date;
  dueDate: Date;
}

export interface HoldedOption {
  id: string;
  name: string;
  /** Chart-of-accounts number, absent on catalogues that have none. */
  number?: number;
}

export interface HoldedDocumentResult {
  id: string;
  number: string | null;
}

export interface HoldedDocumentRecipients {
  emails: string[];
  cc: string[];
}

export type HoldedEstimateRecipients = HoldedDocumentRecipients;

export interface HoldedInvoiceLineSummary {
  name: string | null;
  description: string | null;
  serviceId: string | null;
  accountId: string | null;
  units: number;
  priceCents: number;
  taxes: string[];
}

export interface HoldedInvoiceSummary {
  id: string;
  number: string | null;
  date: string | null;
  dueDate: string | null;
  totalCents: number;
  status: string | null;
  contactId: string | null;
  taxIncluded: boolean;
  items: HoldedInvoiceLineSummary[];
}

export interface HoldedInvoiceEvidence {
  source: { id: string; doc_type: string } | null;
  draft: boolean;
  paidCents: number;
  pendingCents: number;
  payments: Array<{ id: string; amountCents: number; date: string | null; bankId: string }>;
}

/** What the booking screen compares against; not the whole Holded record. */
export interface HoldedContact {
  id: string;
  name: string;
  taxId: string | null;
  email: string | null;
  /** Holded keeps two numbers and n8n filled the mobile one. */
  phone: string | null;
  addressLine: string | null;
  city: string | null;
  province: string | null;
  postalCode: string | null;
  country: string | null;
}

export interface HoldedEstimateSummary {
  id: string;
  number: string | null;
  description: string | null;
  date: string | null;
  /** Cents, so the screen formats the amount instead of echoing Holded's commas. */
  totalCents: number | null;
  status: string | null;
  contactId: string | null;
  contactName: string | null;
  /** False once approved; Holded's `status` stays "pending" either way. */
  draft?: boolean | null;
  /** The document this one was converted from, when Holded reports it. */
  source?: { id: string; docType: string } | null;
}

export interface HoldedClient {
  /** Cheapest authenticated call, used by the settings screen. */
  ping(): Promise<void>;
  /**
   * Throws instead of returning an empty list, so the caller can tell a rejected
   * key from an account that genuinely holds no entries.
   */
  listCatalogue(resource: HoldedCatalogueResource): Promise<HoldedOption[]>;
  listTreasuryAccounts(options?: HoldedReadOptions): Promise<HoldedTreasuryAccount[]>;
  listBankMovements(input: { accountId: string; startDate: string; cursor?: string }): Promise<{
    items: HoldedBankMovementPayload[];
    hasMore: boolean;
    cursor: string | null;
  }>;
  findContactByTaxId(taxId: string): Promise<HoldedContact | null>;
  getContact(contactId: string, options?: HoldedReadOptions): Promise<HoldedContact | null>;
  createContact(input: HoldedContactInput): Promise<{ id: string }>;
  updateContact(contactId: string, input: HoldedContactInput): Promise<void>;
  /** Linked WordPress-managed people that must receive estimate copies. */
  listDelegateEmails(contactId: string): Promise<string[]>;
  listFiscalContacts(): Promise<HoldedFiscalContact[]>;
  listEstimatesByContact(
    contactId: string,
    options?: HoldedReadOptions,
  ): Promise<HoldedEstimateSummary[]>;
  /** Every estimate in the account, so an operator can find one without a booking. */
  /** The same summary shape as estimates; `number` is null while the invoice is a draft. */
  listInvoicesByContact(
    contactId: string,
    options?: HoldedReadOptions,
  ): Promise<HoldedEstimateSummary[]>;
  listEstimates(): Promise<HoldedEstimateSummary[]>;
  getEstimate(
    estimateId: string,
    options?: HoldedReadOptions,
  ): Promise<HoldedEstimateSummary | null>;
  getInvoice(invoiceId: string): Promise<HoldedInvoiceSummary | null>;
  listNumberingSeries(type: HoldedNumberingType): Promise<HoldedOption[]>;
  /**
   * Takes the document out of draft and stamps its approval date. The number
   * comes from the series at creation; this is what makes it final.
   */
  approveEstimate(estimateId: string): Promise<void>;
  approveInvoice(invoiceId: string): Promise<void>;
  readService(serviceId: string, options?: HoldedReadOptions): Promise<HoldedService>;
  createEstimate(input: HoldedDocumentInput): Promise<HoldedDocumentResult>;
  sendEstimate(
    estimateId: string,
    recipients: HoldedDocumentRecipients,
    mailTemplateId?: string,
    subject?: string,
  ): Promise<void>;
  sendInvoice(
    invoiceId: string,
    recipients: HoldedDocumentRecipients,
    mailTemplateId?: string,
    subject?: string,
  ): Promise<void>;
  createInvoice(input: HoldedInvoiceInput): Promise<HoldedDocumentResult>;
  convertEstimateToInvoice(input: {
    estimateId: string;
    date: Date;
    numberingSeriesId: string;
  }): Promise<{ id: string }>;
  /** Line prices must exclude tax: Holded adds each line's tax on top. */
  configureReserveInvoice(invoiceId: string, input: HoldedInvoiceInput): Promise<void>;
  getInvoiceEvidence(invoiceId: string): Promise<HoldedInvoiceEvidence>;
  registerInvoicePayment(
    invoiceId: string,
    input: {
      amountCents: number;
      accountId: string;
      date: Date;
    },
  ): Promise<void>;
  reconcileBankPayment(input: {
    accountId: string;
    movementId: string;
    collectionId: string;
  }): Promise<void>;
  replaceEstimateLines(estimateId: string, items: HoldedDocumentLine[]): Promise<void>;
  readEstimateDetail(estimateId: string): Promise<HoldedEstimateDetail>;
  /** Rewrites the stay a booking's estimate describes, replacing all its lines. */
  updateEstimate(
    estimateId: string,
    input: {
      description: string;
      notes: string;
      items: HoldedDocumentLine[];
      taxIncluded?: boolean;
    },
  ): Promise<void>;
  removeEstimateDeductions(
    estimateId: string,
    input: {
      contactId: string;
      names: readonly string[];
      serviceIds: readonly string[];
    },
  ): Promise<boolean>;
}

function classify(outcome: ProviderHttpOutcome): HoldedError | null {
  if (outcome.kind === "network_error") {
    return new HoldedError("unavailable", "Holded is unreachable");
  }
  if (outcome.status === 401 || outcome.status === 403) {
    return new HoldedError("unauthorized", "Holded rejected the API key");
  }
  if (outcome.status === 404) {
    return new HoldedError("not_found", "Holded resource not found");
  }
  if (outcome.status === 429) {
    return new HoldedError("rate_limited", "Holded rate limit reached");
  }
  if (outcome.status === 408) {
    return new HoldedError("unavailable", "Holded request outcome is unknown");
  }
  if (outcome.status >= 400 && outcome.status < 500) {
    return new HoldedError("invalid_request", "Holded refused the request");
  }
  if (outcome.status < 200 || outcome.status >= 300) {
    return new HoldedError("unavailable", "Holded returned an error");
  }
  return null;
}

/**
 * Keeps Holded's validation response for a refused request, bounded, so the
 * log says which field it rejected.
 */
export function holdedRejection(body: string | null): string | null {
  return body?.replace(/\s+/gu, " ").trim().slice(0, 800) || null;
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

/**
 * Reads a Holded decimal. Catalogue prices arrive as `"30.9091"` but document
 * amounts as `"461,82"`, so whichever separator comes last is the decimal one.
 */
function parseDecimal(value: string | number | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  const lastComma = trimmed.lastIndexOf(",");
  const lastDot = trimmed.lastIndexOf(".");
  const normalised =
    lastComma > lastDot
      ? trimmed.replace(/\./gu, "").replace(",", ".")
      : trimmed.replace(/,/gu, "");

  const parsed = Number(normalised);
  return Number.isFinite(parsed) ? parsed : null;
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function today(): string {
  return isoDate(new Date());
}

function writableContact(raw: z.infer<typeof contactSchema>): Record<string, unknown> {
  return {
    name: raw.name,
    code: raw.code,
    vat_number: raw.vat_number,
    trade_name: raw.trade_name,
    is_person: raw.is_person,
    email: raw.email,
    phone: raw.phone,
    mobile: raw.mobile,
    website: raw.website?.trim() ? raw.website : undefined,
    type: raw.type,
    client_record: raw.client_record?.num,
    supplier_record: raw.supplier_record?.num,
    iban: raw.iban,
    swift: raw.swift,
    sepa_ref: raw.sepa_ref,
    bill_address: raw.bill_address
      ? {
          address: raw.bill_address.address,
          city: raw.bill_address.city,
          postal_code: raw.bill_address.postal_code,
          province: raw.bill_address.province,
          country: raw.bill_address.country,
          country_code: raw.bill_address.country_code,
          info: raw.bill_address.info,
        }
      : raw.bill_address,
    tags: raw.tags,
    contact_persons: raw.contact_persons?.map(({ person_id }) => ({ person_id })),
    custom_fields: raw.custom_fields,
    defaults: raw.defaults
      ? {
          sales_channel: raw.defaults.sales_channel,
          expenses_account: raw.defaults.expenses_account,
          due_days: raw.defaults.due_days,
          payment_day: raw.defaults.payment_day,
          payment_method: raw.defaults.payment_method,
          discount: raw.defaults.discount,
          language: raw.defaults.language,
          currency: raw.defaults.currency,
          sales_tax: raw.defaults.sales_tax,
          purchases_tax: raw.defaults.purchases_tax,
          numbering_series: raw.defaults.numbering_series
            ? {
                invoice: raw.defaults.numbering_series.invoice,
                receipt: raw.defaults.numbering_series.receipt,
                salesorder: raw.defaults.numbering_series.salesorder,
                estimate: raw.defaults.numbering_series.estimate,
                order: raw.defaults.numbering_series.order,
                proform: raw.defaults.numbering_series.proform,
                waybill: raw.defaults.numbering_series.waybill,
              }
            : raw.defaults.numbering_series,
        }
      : raw.defaults,
  };
}

const cataloguePageSchema = z.object({
  items: z.array(
    z.object({ id: z.union([z.string(), z.number()]).transform(String) }).catchall(z.unknown()),
  ),
  has_more: z.boolean().optional(),
  cursor: z.string().nullish(),
});

/** Every catalogue carries an id; the human label sits under a different key. */
function readCataloguePage(payload: unknown) {
  const parsed = cataloguePageSchema.safeParse(payload);
  if (!parsed.success) {
    throw new HoldedError(
      "malformed_response",
      "Holded catalogue did not match the expected shape",
    );
  }

  const options = parsed.data.items.map((item) => {
    const label = ["name", "description", "code"]
      .map((key) => item[key])
      .find((value) => typeof value === "string" && value.trim().length > 0);

    const named = typeof label === "string" ? label.trim() : item.id;
    // A sales channel is only meaningful alongside the ledger account it posts
    // to, which it reports as `account_num`.
    const number = typeof item.number === "number" ? item.number : item.account_num;

    return typeof number === "number"
      ? { id: item.id, name: `${number} · ${named}`, number }
      : { id: item.id, name: named };
  });

  return { options, cursor: parsed.data.has_more ? (parsed.data.cursor ?? null) : null };
}

export function createHoldedClient(
  apiKey: string,
  httpClient: ProviderHttpClient = nativeProviderHttpClient,
  caller: HoldedCaller = "unknown",
): HoldedClient {
  const credentialScope = `${createHash("sha256")
    .update(apiKey)
    .digest("base64url")}:${cacheTransportScope(httpClient)}`;

  async function execute(input: Parameters<typeof executeProviderRequest>[0]) {
    const outcome = await executeProviderRequest(input);
    logger.info(
      {
        event: "holded_request",
        endpoint: holdedEndpointTemplate(input.logicalUrl),
        method: ["GET", "POST", "PUT", "DELETE"].includes(input.init.method ?? "")
          ? input.init.method
          : "unknown",
        caller: holdedCallerSchema.safeParse(caller).data ?? "unknown",
        outcome: outcome.kind,
        status: outcome.kind === "response" ? outcome.status : null,
        statusClass: outcome.kind === "response" ? outcome.statusClass : null,
        bodyTooLarge: outcome.kind === "response" && outcome.bodyTooLarge,
        durationMs: outcome.durationMs,
        ...(outcome.kind === "response" && (outcome.status === 400 || outcome.status === 422)
          ? { rejection: holdedRejection(outcome.body) }
          : {}),
      },
      "Holded request completed",
    );
    return outcome;
  }

  async function send(
    logicalUrl: string,
    init: Record<string, unknown>,
    maxResponseBytes?: number,
  ): Promise<unknown> {
    const outcome = await execute({
      client: httpClient,
      logicalUrl,
      init,
      timeoutMs: HOLDED_TIMEOUT_MS,
      maxResponseBytes,
    });

    const failure = classify(outcome);
    if (failure) throw failure;
    if (outcome.kind === "response" && outcome.bodyTooLarge) {
      throw new HoldedError("response_too_large", "Holded response exceeded the permitted size");
    }
    if (outcome.kind !== "response" || outcome.body === null) {
      throw new HoldedError("malformed_response", "Holded response could not be read");
    }

    try {
      return JSON.parse(outcome.body);
    } catch {
      throw new HoldedError("malformed_response", "Holded returned invalid JSON");
    }
  }

  async function request(
    method: string,
    path: string,
    body?: unknown,
    maxResponseBytes = HOLDED_CATALOGUE_RESPONSE_LIMIT_BYTES,
  ): Promise<unknown> {
    return send(
      `${HOLDED_BASE_URL}${path}`,
      {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: serializeProviderJson(body) }),
      },
      maxResponseBytes,
    );
  }

  async function treasuryRequest(path: string): Promise<unknown> {
    return request("GET", path, undefined, HOLDED_RESPONSE_LIMIT_BYTES);
  }

  function toLine(line: HoldedDocumentLine): Record<string, unknown> {
    return {
      name: line.name,
      description: line.description,
      service_id: line.serviceId,
      units: line.units,
      price: line.price,
      discount: line.discount ?? 0,
      taxes: line.taxes ?? [],
      account: line.accountId,
    };
  }

  // A PUT replaces every field it omits, and an omitted date becomes today, which Holded rejects
  // as a "duplicate" number for an older estimate. Every full rewrite therefore sends them back.
  async function estimateDates(estimateId: string) {
    const parsed = z
      .object({ date: z.string().min(1), due_date: z.string().nullish() })
      .safeParse(await request("GET", `/estimates/${holdedProviderIdSchema.parse(estimateId)}`));
    if (!parsed.success) {
      throw new HoldedError("malformed_response", "Estimate date could not be read");
    }
    return { date: parsed.data.date, due_date: parsed.data.due_date ?? null };
  }

  async function mutate(method: "POST" | "PUT", path: string, body: unknown): Promise<unknown> {
    const outcome = await execute({
      client: httpClient,
      logicalUrl: `${HOLDED_BASE_URL}${path}`,
      init: {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: serializeProviderJson(body),
      },
      timeoutMs: HOLDED_TIMEOUT_MS,
      maxResponseBytes: HOLDED_RESPONSE_LIMIT_BYTES,
    });
    const failure = classify(outcome);
    if (failure) {
      throw new HoldedMutationError(
        failure.code,
        ["unauthorized", "not_found", "rate_limited", "invalid_request"].includes(failure.code)
          ? "definitive_failure"
          : "unknown",
      );
    }
    if (outcome.kind !== "response" || outcome.bodyTooLarge) {
      throw new HoldedMutationError("malformed_response", "unknown");
    }
    if (!outcome.body) return null;
    try {
      return JSON.parse(outcome.body);
    } catch {
      throw new HoldedMutationError("malformed_response", "unknown");
    }
  }

  /** Creates return the identifier only; the number needs a second read. */
  async function readDocumentNumber(collection: string, id: string): Promise<string | null> {
    const parsed = documentSchema.safeParse(await request("GET", `/${collection}/${id}`));
    return parsed.success ? (parsed.data.document_number ?? null) : null;
  }

  async function createDocument(
    collection: string,
    body: Record<string, unknown>,
  ): Promise<HoldedDocumentResult> {
    let payload: unknown;
    try {
      payload = await request("POST", `/${collection}`, body);
    } catch (error) {
      const failure = error instanceof HoldedError ? error : null;
      const definitive =
        failure !== null &&
        ["unauthorized", "not_found", "rate_limited", "invalid_request"].includes(failure.code);
      throw new HoldedCreationError(
        failure?.code ?? "unavailable",
        definitive ? "definitive_failure" : "unknown",
        `Holded ${collection} creation failed`,
      );
    } finally {
      if (collection === "estimates") {
        invalidateCachedHoldedReads(`${credentialScope}:estimate:`);
      }
    }

    const parsed = createdSchema.safeParse(payload);
    if (!parsed.success) {
      throw new HoldedCreationError(
        "malformed_response",
        "unknown",
        `Holded did not return an identifier for the ${collection} document`,
      );
    }

    let number: string | null = null;
    try {
      number = await readDocumentNumber(collection, parsed.data.id);
    } catch {
      // The POST returned an id, so the document is safely identifiable even
      // when the optional number read-back is temporarily unavailable.
    }
    return {
      id: parsed.data.id,
      number,
    };
  }

  async function sendDocument(
    collection: "estimates" | "invoices",
    documentId: string,
    recipients: HoldedDocumentRecipients,
    mailTemplateId?: string,
    subject?: string,
  ): Promise<void> {
    const outcome = await execute({
      client: httpClient,
      logicalUrl: `${HOLDED_BASE_URL}/${collection}/${documentId}/send`,
      init: {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: serializeProviderJson({
          emails: recipients.emails,
          cc: recipients.cc,
          subject,
          mail_template_id: mailTemplateId,
        }),
      },
      timeoutMs: HOLDED_TIMEOUT_MS,
      maxResponseBytes: HOLDED_CATALOGUE_RESPONSE_LIMIT_BYTES,
    });

    if (outcome.kind === "network_error") {
      throw new HoldedDeliveryError("unavailable", "unknown", "Holded delivery outcome is unknown");
    }

    const failure = classify(outcome);
    if (failure) {
      throw new HoldedDeliveryError(
        failure.code,
        failure.code === "unavailable" ? "unknown" : "definitive_failure",
        failure.code === "unavailable"
          ? "Holded delivery outcome is unknown"
          : "Holded refused document delivery",
      );
    }
  }

  async function readContactForWrite(contactId: string) {
    const parsed = contactSchema.safeParse(await request("GET", `/contacts/${contactId}`));
    if (!parsed.success || !parsed.data.name?.trim()) {
      throw new HoldedError(
        "malformed_response",
        "Holded contact did not match the writable shape",
      );
    }
    return parsed.data;
  }

  async function replaceContact(
    contactId: string,
    current: z.infer<typeof contactSchema>,
    changes: Record<string, unknown>,
  ) {
    await request("PUT", `/contacts/${contactId}`, {
      ...writableContact(current),
      ...changes,
    });
  }

  return {
    async ping() {
      await request("GET", "/services?limit=1");
    },

    listCatalogue(resource) {
      return cachedHoldedRead(
        `${credentialScope}:catalogue:${resource}`,
        HOLDED_CATALOGUE_CACHE_MS,
        async () => {
          const collected: HoldedOption[] = [];
          let cursor: string | null = null;

          for (let page = 0; page < HOLDED_MAX_CATALOGUE_PAGES; page += 1) {
            const query = new URLSearchParams({
              limit: String(HOLDED_CATALOGUE_PAGE_SIZE),
            });
            if (cursor) query.set("cursor", cursor);

            const payload: unknown = await request("GET", `/${resource}?${query.toString()}`);
            const { options, cursor: next } = readCataloguePage(payload);
            collected.push(...options);

            if (!next) break;
            cursor = next;
          }

          return collected;
        },
      );
    },

    listTreasuryAccounts(options) {
      return cachedHoldedRead(
        `${credentialScope}:treasury-accounts:all`,
        HOLDED_REFERENCE_CACHE_MS,
        async () => {
          const accounts: HoldedTreasuryAccount[] = [];
          const seenCursors = new Set<string>();
          let cursor: string | null = null;

          for (let page = 0; page < HOLDED_MAX_CATALOGUE_PAGES; page += 1) {
            const query = new URLSearchParams({
              limit: String(HOLDED_TREASURY_PAGE_LIMIT),
            });
            if (cursor) query.set("cursor", cursor);

            const parsed = holdedTreasuryAccountPageSchema.safeParse(
              await treasuryRequest(`/treasury/accounts?${query.toString()}`),
            );
            if (!parsed.success) {
              throw new HoldedError(
                "malformed_response",
                "Holded treasury accounts did not match the expected shape",
              );
            }

            accounts.push(...parsed.data.items);
            if (!parsed.data.has_more) return accounts;

            const nextCursor = parsed.data.cursor;
            if (!nextCursor || seenCursors.has(nextCursor)) {
              throw new HoldedError(
                "malformed_response",
                "Holded treasury account pagination returned an unusable cursor",
              );
            }
            seenCursors.add(nextCursor);
            cursor = nextCursor;
          }

          throw new HoldedError(
            "malformed_response",
            "Holded treasury account pagination exceeded the safety limit",
          );
        },
        options,
      );
    },

    async listBankMovements(input) {
      const parsedInput = z
        .object({
          accountId: holdedProviderIdSchema,
          startDate: nonFutureBankDateSchema,
          cursor: z.string().min(1).optional(),
        })
        .strict()
        .safeParse(input);
      if (!parsedInput.success) {
        throw new HoldedError("invalid_request", "Invalid Holded movement request");
      }

      const query = new URLSearchParams({
        start_date: parsedInput.data.startDate,
        limit: String(HOLDED_TREASURY_PAGE_LIMIT),
      });
      if (parsedInput.data.cursor) query.set("cursor", parsedInput.data.cursor);

      const parsedPage = holdedBankMovementPageSchema.safeParse(
        await treasuryRequest(
          `/treasury/accounts/${parsedInput.data.accountId}/bank-movements?${query.toString()}`,
        ),
      );
      if (!parsedPage.success) {
        throw new HoldedError(
          "malformed_response",
          "Holded bank movements did not match the expected page shape",
        );
      }

      return {
        items: parsedPage.data.items,
        hasMore: parsedPage.data.has_more,
        cursor: parsedPage.data.cursor,
      };
    },

    /** The tax id is an exact-match filter, so no scan is needed. */
    async findContactByTaxId(taxId) {
      const query = new URLSearchParams({ code: taxId.trim(), limit: "1" });
      const payload = await request("GET", `/contacts?${query.toString()}`);
      const parsed = z
        .object({ items: z.array(contactSchema) })
        .catchall(z.unknown())
        .safeParse(payload);

      if (!parsed.success) {
        throw new HoldedError(
          "malformed_response",
          "Holded contact list did not match the expected shape",
        );
      }

      const [match] = parsed.data.items;
      return match ? toContact(match) : null;
    },

    getContact(contactId, options) {
      return cachedHoldedRead(
        `${credentialScope}:contact:detail:${contactId}`,
        HOLDED_DOCUMENT_READ_CACHE_MS,
        async () => {
          try {
            const parsed = contactSchema.safeParse(await request("GET", `/contacts/${contactId}`));
            return parsed.success ? toContact(parsed.data) : null;
          } catch (error) {
            if (error instanceof HoldedError && error.code === "not_found") return null;
            throw error;
          }
        },
        options,
      );
    },

    listEstimatesByContact(contactId, options) {
      return cachedHoldedRead(
        `${credentialScope}:estimate:contact:${contactId}`,
        HOLDED_DOCUMENT_READ_CACHE_MS,
        async () => {
          const query = new URLSearchParams({ contact_id: contactId, limit: "100" });
          const payload = await request("GET", `/estimates?${query.toString()}`);
          const parsed = z
            .object({ items: z.array(estimateSummarySchema) })
            .catchall(z.unknown())
            .safeParse(payload);

          if (!parsed.success) {
            throw new HoldedError(
              "malformed_response",
              "Holded estimate list did not match the expected shape",
            );
          }

          return (
            parsed.data.items
              // Filtered again locally, so a server that ignored the parameter cannot
              // put another customer's estimate in front of an operator.
              .filter((item) => item.contact_id === contactId)
              .map(toEstimate)
          );
        },
        options,
      );
    },

    listInvoicesByContact(contactId, options) {
      return cachedHoldedRead(
        `${credentialScope}:invoice:contact:${contactId}`,
        HOLDED_DOCUMENT_READ_CACHE_MS,
        async () => {
          const query = new URLSearchParams({ contact_id: contactId, limit: "100" });
          const payload = await request("GET", `/invoices?${query.toString()}`);
          const parsed = z
            .object({ items: z.array(estimateSummarySchema) })
            .catchall(z.unknown())
            .safeParse(payload);

          if (!parsed.success) {
            throw new HoldedError(
              "malformed_response",
              "Holded invoice list did not match the expected shape",
            );
          }

          return parsed.data.items.filter((item) => item.contact_id === contactId).map(toEstimate);
        },
        options,
      );
    },

    listEstimates() {
      return cachedHoldedRead(
        `${credentialScope}:estimate:all`,
        HOLDED_DOCUMENT_READ_CACHE_MS,
        async () => {
          const collected: HoldedEstimateSummary[] = [];
          let cursor: string | null = null;

          for (let page = 0; page < HOLDED_MAX_CATALOGUE_PAGES; page += 1) {
            const query = new URLSearchParams({
              limit: String(HOLDED_CATALOGUE_PAGE_SIZE),
            });
            if (cursor) query.set("cursor", cursor);

            const payload: unknown = await request("GET", `/estimates?${query.toString()}`);
            const parsed = estimatePageSchema.safeParse(payload);
            if (!parsed.success) {
              throw new HoldedError(
                "malformed_response",
                "Holded estimate list did not match the expected shape",
              );
            }

            collected.push(...parsed.data.items.map(toEstimate));
            const next = parsed.data.has_more ? (parsed.data.cursor ?? null) : null;
            if (!next) break;
            cursor = next;
          }

          return collected;
        },
      );
    },

    getEstimate(estimateId, options) {
      return cachedHoldedRead(
        `${credentialScope}:estimate:detail:${estimateId}`,
        HOLDED_DOCUMENT_READ_CACHE_MS,
        async () => {
          try {
            const parsed = estimateSummarySchema.safeParse(
              await request("GET", `/estimates/${estimateId}`),
            );
            return parsed.success ? toEstimate(parsed.data) : null;
          } catch (error) {
            if (error instanceof HoldedError && error.code === "not_found") return null;
            throw error;
          }
        },
        options,
      );
    },

    async getInvoice(invoiceId) {
      try {
        const parsed = invoiceSchema.safeParse(await request("GET", `/invoices/${invoiceId}`));
        if (!parsed.success) {
          throw new HoldedError(
            "malformed_response",
            "Holded invoice did not match the expected shape",
          );
        }

        const total = parseDecimal(parsed.data.total);
        const items = parsed.data.lines.map((item) => ({
          name: item.name?.trim() || null,
          description: item.description?.trim() || null,
          serviceId: item.service_id ?? null,
          accountId: item.account ?? null,
          units: parseDecimal(item.units),
          price: parseDecimal(item.price),
          taxes: item.taxes,
        }));
        if (total === null || items.some((item) => item.units === null || item.price === null)) {
          throw new HoldedError("malformed_response", "Holded invoice amounts could not be read");
        }

        return {
          id: parsed.data.id,
          number: parsed.data.document_number?.trim() || null,
          date: parsed.data.date ?? null,
          dueDate: parsed.data.due_date ?? null,
          totalCents: toCents(total),
          status: parsed.data.status ?? null,
          contactId: parsed.data.contact_id ?? null,
          taxIncluded: parsed.data.tax_included ?? false,
          items: items.map((item) => ({
            name: item.name,
            description: item.description,
            serviceId: item.serviceId,
            accountId: item.accountId,
            units: item.units!,
            priceCents: toCents(item.price!),
            taxes: item.taxes,
          })),
        };
      } catch (error) {
        if (error instanceof HoldedError && error.code === "not_found") return null;
        throw error;
      }
    },

    async createContact(input) {
      const payload = await request("POST", "/contacts", {
        name: input.name,
        code: input.code,
        email: input.email,
        phone: input.phone ?? undefined,
        type: "client",
        is_person: false,
        bill_address: {
          address: input.address ?? undefined,
          city: input.city ?? undefined,
          postal_code: input.postalCode ?? undefined,
          province: input.province ?? undefined,
          country: input.country ?? undefined,
        },
      });

      const parsed = createdSchema.safeParse(payload);
      if (!parsed.success) {
        throw new HoldedError(
          "malformed_response",
          "Holded did not return an identifier for the created contact",
        );
      }
      invalidateCachedHoldedReads(`${credentialScope}:contact:detail:${parsed.data.id}`);
      return { id: parsed.data.id };
    },

    /**
     * A partial write blanks every field it omits — the tax id and the whole
     * billing address included — so the record is read back and merged.
     */
    async updateContact(contactId, input) {
      const current = await readContactForWrite(contactId);
      try {
        await replaceContact(contactId, current, {
          name: input.name,
          code: input.code,
          email: input.email,
          phone: input.phone ?? null,
          bill_address: {
            ...current.bill_address,
            address: input.address ?? null,
            city: input.city ?? null,
            postal_code: input.postalCode ?? null,
            province: input.province ?? null,
            country: input.country ?? null,
          },
        });
      } finally {
        invalidateCachedHoldedReads(`${credentialScope}:contact:detail:${contactId}`);
      }
    },

    async listFiscalContacts() {
      const items: HoldedFiscalContact[] = [];
      const cursors = new Set<string>();
      let cursor: string | null = null;
      for (let page = 0; page < HOLDED_MAX_CATALOGUE_PAGES; page++) {
        const query = new URLSearchParams({ limit: String(HOLDED_CATALOGUE_PAGE_SIZE) });
        if (cursor) query.set("cursor", cursor);
        const parsed = contactPageSchema
          .extend({ has_more: z.boolean() })
          .safeParse(await request("GET", `/contacts?${query}`));
        if (
          !parsed.success ||
          parsed.data.items.length > HOLDED_CATALOGUE_PAGE_SIZE ||
          (parsed.data.has_more && !parsed.data.items.length)
        ) {
          throw new HoldedError("malformed_response", "Incomplete fiscal contact snapshot");
        }
        items.push(...parsed.data.items);
        if (!parsed.data.has_more) {
          if (parsed.data.cursor)
            throw new HoldedError("malformed_response", "Inconsistent fiscal contact pagination");
          return items;
        }
        const next = parsed.data.cursor?.trim();
        if (!next || cursors.has(next))
          throw new HoldedError("malformed_response", "Invalid fiscal contact cursor");
        cursors.add(next);
        cursor = next;
      }
      throw new HoldedError(
        "malformed_response",
        "Fiscal contact snapshot exceeded its page limit",
      );
    },

    async listDelegateEmails(contactId) {
      const emails = new Set<string>();
      const markerPrefix = `berea-wp-delegate:${contactId}:`;
      let cursor: string | null = null;

      for (let page = 0; page < HOLDED_MAX_CATALOGUE_PAGES; page += 1) {
        const query = new URLSearchParams({ limit: String(HOLDED_CATALOGUE_PAGE_SIZE) });
        if (cursor) query.set("cursor", cursor);

        const payload = await request("GET", `/contacts?${query.toString()}`);
        const parsed = delegateContactPageSchema.safeParse(payload);
        if (!parsed.success) {
          throw new HoldedError(
            "malformed_response",
            "Holded contact list did not match the expected shape",
          );
        }

        for (const candidate of parsed.data.items) {
          if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
            continue;
          const person = candidate as Record<string, unknown>;
          const code = typeof person.code === "string" ? person.code.trim() : "";
          if (!code.startsWith(markerPrefix)) continue;

          const normalizedEmail =
            typeof person.email === "string" ? person.email.trim().toLowerCase() : "";
          if (
            !delegateCodeSuffixSchema.safeParse(code.slice(markerPrefix.length)).success ||
            person.is_person !== true ||
            !delegateEmailSchema.safeParse(normalizedEmail).success
          ) {
            throw new HoldedError(
              "malformed_response",
              "A managed Holded delegate did not match the expected shape",
            );
          }
          emails.add(normalizedEmail);
        }

        const next = parsed.data.cursor?.trim() || null;
        if (parsed.data.has_more !== true && !next) return [...emails].sort();
        if (!next || next === cursor) {
          throw new HoldedError(
            "malformed_response",
            "Holded contact pagination did not return a usable cursor",
          );
        }
        cursor = next;
      }

      throw new HoldedError(
        "malformed_response",
        "Holded contact pagination exceeded the safety limit",
      );
    },

    readService(serviceId, options) {
      return cachedHoldedRead(
        `${credentialScope}:service:${serviceId}`,
        HOLDED_DOCUMENT_READ_CACHE_MS,
        async () => {
          const payload = await request("GET", `/services/${serviceId}`);
          const parsed = serviceSchema.safeParse(payload);

          if (!parsed.success) {
            throw new HoldedError(
              "malformed_response",
              "Holded service did not match the expected shape",
            );
          }

          const price = parseDecimal(parsed.data.price);
          if (price === null) {
            throw new HoldedError("malformed_response", "Holded service carries no usable price");
          }
          return {
            priceCents: toCents(price),
            price,
            name: parsed.data.name?.trim() || undefined,
            accountId: parsed.data.sales_channel_id ?? null,
          };
        },
        options,
      );
    },

    async createEstimate(input) {
      return createDocument("estimates", {
        contact_id: input.contactId,
        date: today(),
        description: input.description,
        notes: input.notes,
        language: input.language,
        currency: "EUR",
        tax_included: TAX_INCLUDED,
        number_line_id: input.numberingSeriesId,
        payment_method_id: input.paymentMethodId,
        items: input.items.map(toLine),
      });
    },

    listNumberingSeries(type) {
      return cachedHoldedRead(
        `${credentialScope}:numbering-series:${type}`,
        HOLDED_REFERENCE_CACHE_MS,
        async () => {
          const payload = await request("GET", `/numbering-series/${type}`);
          const { options } = readCataloguePage(payload);
          return options.map((option) => ({
            ...option,
            name: option.name.replace(/^l[i\u00ed]nea\s+([ef])$/iu, (_label, series: string) =>
              series.toUpperCase(),
            ),
          }));
        },
      );
    },

    async approveEstimate(estimateId) {
      try {
        await request("POST", `/estimates/${estimateId}/approve`);
      } finally {
        invalidateCachedHoldedReads(`${credentialScope}:estimate:`);
      }
    },

    async approveInvoice(invoiceId) {
      await request("POST", `/invoices/${invoiceId}/approve`);
    },

    async sendEstimate(estimateId, recipients, mailTemplateId, subject) {
      await sendDocument("estimates", estimateId, recipients, mailTemplateId, subject);
    },

    async sendInvoice(invoiceId, recipients, mailTemplateId, subject) {
      await sendDocument("invoices", invoiceId, recipients, mailTemplateId, subject);
    },

    async createInvoice(input) {
      return createDocument("invoices", {
        contact_id: input.contactId,
        date: isoDate(input.date),
        due_date: isoDate(input.dueDate),
        description: input.description,
        notes: input.notes,
        language: input.language,
        currency: "EUR",
        tax_included: TAX_INCLUDED,
        number_line_id: input.numberingSeriesId,
        payment_method_id: input.paymentMethodId,
        items: input.items.map(toLine),
      });
    },

    async convertEstimateToInvoice(input) {
      const payload = await mutate("POST", "/documents/convert", {
        source_type: "estimate",
        source_id: holdedProviderIdSchema.parse(input.estimateId),
        target_type: "invoice",
        date: isoDate(input.date),
        due_date: isoDate(input.date),
        number_line_id: holdedProviderIdSchema.parse(input.numberingSeriesId),
        draft: true,
      });
      const parsed = z.object({ id: holdedProviderIdSchema }).safeParse(payload);
      if (!parsed.success) throw new HoldedMutationError("malformed_response", "unknown");
      invalidateCachedHoldedReads(`${credentialScope}:estimate:`);
      return parsed.data;
    },

    async configureReserveInvoice(invoiceId, input) {
      await mutate("PUT", `/invoices/${holdedProviderIdSchema.parse(invoiceId)}`, {
        contact_id: input.contactId,
        date: isoDate(input.date),
        due_date: isoDate(input.dueDate),
        description: input.description,
        notes: input.notes,
        language: input.language,
        currency: "EUR",
        // Holded ignores tax-inclusive prices on invoices, so lines carry net prices.
        tax_included: false,
        discount: 0,
        payment_method_id: input.paymentMethodId,
        items: input.items.map(toLine),
      });
    },

    async getInvoiceEvidence(invoiceId) {
      // Invoice amounts arrive with comma decimals in production (`"1619,64"`).
      const money = z
        .union([
          z.string().regex(/^(?:\d+(?:[.,]\d{1,2})?|\d{1,3}(?:\.\d{3})+,\d{1,2})$/u),
          z.number().nonnegative(),
        ])
        .transform((value) => Math.round((parseDecimal(value) ?? Number.NaN) * 100))
        .refine(Number.isSafeInteger);
      const evidence = z
        .object({
          from: z.object({ id: holdedProviderIdSchema, doc_type: z.string() }).nullable(),
          draft: z.boolean(),
          payments_total: money,
          payments_pending: money,
          payments_detail: z.array(
            z.object({
              id: holdedProviderIdSchema,
              amount: money,
              date: z.string().nullable(),
              bank_id: holdedProviderIdSchema,
            }),
          ),
        })
        .safeParse(await request("GET", `/invoices/${holdedProviderIdSchema.parse(invoiceId)}`));
      if (!evidence.success)
        throw new HoldedError("malformed_response", "Invalid invoice evidence");
      return {
        source: evidence.data.from,
        draft: evidence.data.draft,
        paidCents: evidence.data.payments_total,
        pendingCents: evidence.data.payments_pending,
        payments: evidence.data.payments_detail.map((payment) => ({
          id: payment.id,
          amountCents: payment.amount,
          date: payment.date,
          bankId: payment.bank_id,
        })),
      };
    },

    async registerInvoicePayment(invoiceId, input) {
      await mutate("POST", `/invoices/${holdedProviderIdSchema.parse(invoiceId)}/payments`, {
        amount: (input.amountCents / 100).toFixed(2),
        treasury_id: holdedProviderIdSchema.parse(input.accountId),
        date: isoDate(input.date),
      });
    },

    async reconcileBankPayment(input) {
      await mutate(
        "POST",
        `/treasury/accounts/${holdedProviderIdSchema.parse(input.accountId)}/bank-movements/${holdedProviderIdSchema.parse(input.movementId)}/reconcile`,
        {
          documents: [
            {
              document_id: holdedProviderIdSchema.parse(input.collectionId),
              document_type: "collection",
            },
          ],
        },
      );
    },

    async readEstimateDetail(estimateId) {
      const decimal = z.union([z.string().trim().min(1), z.number()]);
      const schema = z.object({
        id: z.string(),
        document_number: z.string().nullish(),
        contact_id: z.string().min(1),
        total: decimal,
        subtotal: decimal.nullish(),
        // Production documents may omit this flag; their line prices exclude tax.
        tax_included: z.boolean().optional(),
        lines: z.array(invoiceLineSchema.extend({ discount: decimal.nullish() })),
      });
      const parsed = schema.safeParse(
        await request("GET", `/estimates/${holdedProviderIdSchema.parse(estimateId)}`),
      );
      if (!parsed.success) {
        const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)");
        throw new HoldedError(
          "malformed_response",
          `Estimate lines could not be read: ${[...new Set(paths)].join(", ")}`,
        );
      }
      function amount(value: string | number) {
        const parsed = parseDecimal(value);
        if (parsed === null) {
          throw new HoldedError("malformed_response", "Invalid decimal in estimate");
        }
        return parsed;
      }
      return {
        id: parsed.data.id,
        number: parsed.data.document_number?.trim() || null,
        contactId: parsed.data.contact_id,
        totalCents: toCents(amount(parsed.data.total)),
        subtotalCents: parsed.data.subtotal == null ? null : toCents(amount(parsed.data.subtotal)),
        taxIncluded: parsed.data.tax_included ?? false,
        items: parsed.data.lines.map((line) => ({
          name: line.name ?? undefined,
          description: line.description ?? undefined,
          serviceId: line.service_id ?? undefined,
          accountId: line.account ?? undefined,
          price: amount(line.price),
          units: amount(line.units),
          taxes: line.taxes,
          discount: amount(line.discount ?? 0),
        })),
      };
    },

    async removeEstimateDeductions(estimateId, input) {
      const schema = z.object({
        id: z.string(),
        contact_id: z.string(),
        date: z.string().min(1),
        due_date: z.string().nullish(),
        tax_included: z.boolean(),
        lines: z
          .array(
            z
              .object({
                name: z.string().nullish(),
                service_id: z.string().nullish(),
                units: z.union([z.string(), z.number()]),
                price: z.union([z.string(), z.number()]),
              })
              .passthrough(),
          )
          .min(1),
      });
      const parsed = schema.safeParse(await request("GET", `/estimates/${estimateId}`));
      if (
        !parsed.success ||
        parsed.data.id !== estimateId ||
        parsed.data.contact_id !== input.contactId ||
        parsed.data.lines.some(
          (line) => parseDecimal(line.price) === null || parseDecimal(line.units) === null,
        )
      ) {
        throw new HoldedError("malformed_response", "Estimate lines could not be safely verified");
      }
      const names = new Set(input.names.map((name) => name.trim().toLowerCase()));
      const serviceIds = new Set(input.serviceIds);
      const items = parsed.data.lines.filter(
        (line) =>
          !(
            parseDecimal(line.price)! < 0 &&
            (names.has(line.name?.trim().toLowerCase() ?? "") ||
              serviceIds.has(line.service_id ?? ""))
          ),
      );
      if (items.length === parsed.data.lines.length) return false;
      if (items.length === 0)
        throw new HoldedError(
          "invalid_request",
          "Removing deductions would leave an empty estimate",
        );
      try {
        await request("PUT", `/estimates/${estimateId}`, {
          date: parsed.data.date,
          due_date: parsed.data.due_date ?? null,
          tax_included: parsed.data.tax_included,
          items,
        });
      } finally {
        invalidateCachedHoldedReads(`${credentialScope}:estimate:`);
      }
      return true;
    },

    async replaceEstimateLines(estimateId, items) {
      // Sending `items` replaces the whole collection; there is no line patch.
      const dates = await estimateDates(estimateId);
      try {
        await request("PUT", `/estimates/${estimateId}`, {
          ...dates,
          tax_included: TAX_INCLUDED,
          items: items.map(toLine),
        });
      } finally {
        invalidateCachedHoldedReads(`${credentialScope}:estimate:`);
      }
    },

    async updateEstimate(estimateId, input) {
      const dates = await estimateDates(estimateId);
      try {
        await request("PUT", `/estimates/${estimateId}`, {
          ...dates,
          description: input.description,
          notes: input.notes,
          tax_included: input.taxIncluded ?? TAX_INCLUDED,
          items: input.items.map(toLine),
        });
      } finally {
        invalidateCachedHoldedReads(`${credentialScope}:estimate:`);
      }
    },
  };
}
