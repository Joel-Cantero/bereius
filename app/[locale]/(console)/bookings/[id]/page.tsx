import type { Metadata } from "next";
import { z } from "zod";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { CalendarDays, ExternalLink, Send, Trash2, TriangleAlert } from "lucide-react";

import type { BookingState } from "@/generated/prisma/enums";
import { Link } from "@/i18n/navigation";
import { noIndexMetadata } from "@/lib/seo";
import { holdedEstimateUrl, holdedInvoiceUrl } from "@/lib/holded/links";
import {
  confirmBookingPaymentCandidateAction,
  resumeBankPaymentAction,
  dismissBookingPaymentCandidateAction,
} from "@/modules/banking/actions/reconciliation";
import { BookingPaymentCandidates } from "@/modules/banking/components/booking-payment-candidates";
import { PaymentOperationStatus } from "@/modules/banking/components/payment-operation-status";
import {
  confirmFinalPaymentCandidateAction,
  resumeFinalPaymentAction,
} from "@/modules/banking/actions/final-payment";
import {
  listBookingPaymentCandidates,
  listFinalPaymentCandidates,
} from "@/modules/banking/services/queries";
import {
  changeCustomerAction,
  createContactAction,
  findCustomerAction,
  linkEstimateAction,
  updateContactAction,
} from "@/modules/booking/actions/contact";
import {
  approveBookingAction,
  approveBookingWithoutEmailAction,
  confirmStayRateAction,
  cancelBookingAction,
  recordPaymentAction,
  rejectBookingAction,
  retryStaySyncAction,
  updateAdvanceAction,
  updateBookingStayAction,
} from "@/modules/booking/actions/decisions";
import { deleteBookingAction } from "@/modules/booking/actions/deletion";
import {
  sendFinalContractAction,
  startStayReviewAction,
} from "@/modules/booking/actions/final-settlement";
import { FinalSettlementForm } from "@/modules/booking/components/final-settlement-form";
import { getFinalSettlementTerms } from "@/modules/booking/services/final-settlement";
import { getStayRateReview } from "@/modules/booking/services/stay-rate";
import { stayRateSchema } from "@/modules/booking/stay-rate";
import {
  AuthorizationError,
  requireBookingActor,
  type BookingActor,
} from "@/modules/booking/authorization";
import { bookingDeletionRefusal } from "@/modules/booking/deletion";
import { ContactSyncButton } from "@/modules/booking/components/contact-sync";
import { CustomerChange } from "@/modules/booking/components/customer-change";
import { HoldedDocumentLookup } from "@/modules/booking/components/holded-document-lookup";
import { resendQuoteAction } from "@/modules/booking/actions/quotes";
import {
  AdvanceEditor,
  DecisionForm,
  PaymentForm,
  QuoteResendForm,
} from "@/modules/booking/components/decision-forms";
import { StayEditor, type StayEditorNotice } from "@/modules/booking/components/stay-editor";
import { BookingHistory } from "@/modules/booking/components/history";
import { BookingLifecycleStates } from "@/modules/booking/components/lifecycle-states";
import { inspectCustomerContact } from "@/modules/booking/services/contact-sync";
import { estimateNamesStay } from "@/modules/booking/services/contracts";
import { getBookingDetail } from "@/modules/booking/services/queries";
import { getLoginPathForLocale, parseLoginLocale } from "@/modules/login/schema";
import { BookingCalendarPanel } from "@/modules/calendar/components/booking-calendar-panel";
import { getBookingCalendar } from "@/modules/calendar/services/links";
import { getGoogleCalendarBookingSyncView } from "@/modules/calendar/services/booking-sync";
import { resendConfirmationMailAction } from "@/modules/booking/actions/confirmation-mail";
import { ConfirmationMailStatus } from "@/modules/booking/components/confirmation-mail-status";
import { getBookingConfirmationMailStatus } from "@/modules/booking/services/mail";
import { sendPaymentReminderAction } from "@/modules/booking/actions/payment-reminder";
import { PaymentReminderForm } from "@/modules/booking/components/payment-reminder";
import { getPaymentReminderView } from "@/modules/booking/services/payment-reminder";
import { retryGoogleCalendarBookingAction } from "@/modules/calendar/actions/booking-sync";
import { BookingCalendarSyncStatus } from "@/modules/calendar/components/booking-calendar-sync-status";
import { ConsolePage } from "@/components/console-page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  BookingMoreActions,
  type BookingMoreActionsItem,
} from "@/modules/booking/components/booking-more-actions";
import { hasFailedStaySync, STAY_EDITABLE_STATES } from "@/modules/booking/services/stay-change";

const LIFECYCLE_PATH = [
  "IN_REVIEW",
  "AWAITING_PAYMENT",
  "CONFIRMED",
  "REVIEWING_STAY",
  "AWAITING_FINAL_PAYMENT",
  "COMPLETED",
] as const satisfies readonly BookingState[];

// Each operational check is shown under the state whose transition performs it.
const STEP_STATE = {
  quote: "IN_REVIEW",
  payment: "AWAITING_PAYMENT",
  invoice: "AWAITING_PAYMENT",
  calendar: "CONFIRMED",
  confirmationMail: "CONFIRMED",
  finalContract: "REVIEWING_STAY",
  finalPayment: "AWAITING_FINAL_PAYMENT",
  finalInvoice: "AWAITING_FINAL_PAYMENT",
} as const satisfies Record<string, BookingState>;

const stayDetails = z.object({
  before: z.object({ startDate: z.iso.date(), endDate: z.iso.date(), headcount: z.number().int() }),
  after: z.object({ startDate: z.iso.date(), endDate: z.iso.date(), headcount: z.number().int() }),
});

const stayReviewDetails = z.object({
  headcount: z.object({ before: z.number().int(), after: z.number().int() }),
  depositCredited: z.boolean(),
  balanceCents: z.number().int(),
});

interface BookingDetailPageProps {
  params: Promise<{ locale: string; id: string }>;
}

export async function generateMetadata({ params }: BookingDetailPageProps): Promise<Metadata> {
  const locale = parseLoginLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "Bookings.detail" });

  return noIndexMetadata({ title: t("title"), description: t("description") });
}

export default async function BookingDetailPage({ params }: BookingDetailPageProps) {
  const { locale: rawLocale, id } = await params;
  const locale = parseLoginLocale(rawLocale);
  setRequestLocale(locale);

  let actor: BookingActor;
  try {
    actor = await requireBookingActor();
  } catch (error) {
    if (error instanceof AuthorizationError) {
      redirect(
        `${getLoginPathForLocale(locale)}?callbackUrl=${encodeURIComponent(`/bookings/${id}`)}`,
      );
    }
    throw error;
  }

  const booking = await getBookingDetail(id);
  if (!booking) notFound();
  const calendar = await getBookingCalendar(booking.id);

  const t = await getTranslations({ locale, namespace: "Bookings" });
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const dateTimeFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
  const cents = (value: number | null) => (value === null ? null : money.format(value / 100));

  const amountToConfirm =
    booking.advanceCents !== null && booking.depositCents !== null
      ? booking.advanceCents + booking.depositCents
      : null;

  const awaitingFinalPayment =
    booking.state === "AWAITING_FINAL_PAYMENT" && !booking.finalPaymentOperation;
  const linkedEstimate = booking.documents.find((document) => document.type === "ESTIMATE");
  const stayRate = stayRateSchema.safeParse(booking.stayRate).data;
  const needsStayRate =
    !linkedEstimate &&
    !stayRate &&
    (booking.state === "IN_REVIEW" || booking.state === "AWAITING_PAYMENT");
  const [
    contact,
    paymentCandidates,
    googleCalendarSync,
    confirmationMail,
    staySyncFailed,
    paymentReminder,
    finalSettlementTerms,
    stayRateReview,
  ] = await Promise.all([
    inspectCustomerContact(booking.id),
    booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation
      ? listBookingPaymentCandidates(booking.id)
      : awaitingFinalPayment
        ? listFinalPaymentCandidates(booking.id)
        : Promise.resolve([]),
    getGoogleCalendarBookingSyncView(booking.id),
    getBookingConfirmationMailStatus(booking.id),
    hasFailedStaySync(booking.id),
    booking.state === "AWAITING_PAYMENT"
      ? getPaymentReminderView(booking.id)
      : Promise.resolve(null),
    booking.state === "REVIEWING_STAY" && linkedEstimate
      ? getFinalSettlementTerms(booking, linkedEstimate.holdedId)
      : null,
    needsStayRate && booking.stayRate === null ? getStayRateReview(booking) : null,
  ]);
  const rateMoney = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 8,
  });
  const linkedEstimateId = linkedEstimate?.holdedId ?? null;
  const linkedEstimateNeedsRefresh =
    booking.state === "AWAITING_PAYMENT" &&
    linkedEstimate !== undefined &&
    amountToConfirm === null;
  const hasUnknownEstimateDelivery = booking.documents.some(
    (document) => document.type === "ESTIMATE" && document.delivery?.status === "UNKNOWN",
  );
  const reserveInvoiceIssuance = booking.documentIssuances[0]?.status;
  const reserveInvoice = booking.documents.find((document) => document.type === "RESERVE_INVOICE");
  const reserveInvoiceDelivery = reserveInvoice?.delivery?.status;
  const reserveInvoiceWasSent =
    reserveInvoiceDelivery === "ACCEPTED" ||
    (reserveInvoiceDelivery === undefined && Boolean(reserveInvoice?.sentAt));
  const reserveInvoiceStatus =
    reserveInvoiceIssuance === "BLOCKED"
      ? "reserveInvoiceBlocked"
      : reserveInvoiceIssuance === "UNKNOWN"
        ? "reserveInvoiceUnknown"
        : reserveInvoiceDelivery === "UNKNOWN"
          ? "reserveInvoiceDeliveryUnknown"
          : reserveInvoiceWasSent
            ? "reserveInvoiceSent"
            : reserveInvoiceIssuance || reserveInvoice
              ? "reserveInvoiceProcessing"
              : null;
  const reserveInvoiceNeedsAttention =
    reserveInvoiceStatus === "reserveInvoiceBlocked" ||
    reserveInvoiceStatus === "reserveInvoiceUnknown" ||
    reserveInvoiceStatus === "reserveInvoiceDeliveryUnknown";
  const canResendQuote =
    !needsStayRate &&
    (!booking.bankPaymentOperation || booking.bankPaymentOperation.status === "COMPLETED") &&
    booking.state === "AWAITING_PAYMENT";
  const linkedEstimateUnsent =
    linkedEstimate !== undefined && !linkedEstimate.sentAt && !linkedEstimate.delivery;
  const lastQuoteEvent = booking.operationEvents.findLast(
    (event) =>
      event.type === "QUOTE_REQUESTED" ||
      event.type === "QUOTE_FAILED" ||
      event.type === "ESTIMATE_APPROVED" ||
      event.type === "DELIVERY_ACCEPTED",
  );
  const quoteProcessingFailed = canResendQuote && lastQuoteEvent?.type === "QUOTE_FAILED";
  // An estimate already names a Holded contact, so the customer is fixed from then on.
  const canChangeCustomer = booking.state === "IN_REVIEW" && linkedEstimate === undefined;

  // Linking an estimate approves the request, so the picker is only offered
  // while the request is under review and nothing is linked yet, and only for
  // the estimates whose description names this stay's dates.
  const estimates =
    linkedEstimateId === null &&
    booking.state === "IN_REVIEW" &&
    (contact.status === "matches" || contact.status === "differs")
      ? contact.estimates.filter((estimate) =>
          estimateNamesStay(estimate.description, booking.startDate, booking.endDate),
        )
      : null;

  const calendarCreation =
    booking.googleCalendarEvent && booking.googleCalendarEvent.status !== "PENDING"
      ? booking.auditEvents.find((event) => event.toState === "CONFIRMED")
      : undefined;
  const calendarComplete = Boolean(calendar?.link || googleCalendarSync.status === "created");
  // An event this app created in Google Calendar already reserves the dates, so a manual link is redundant.
  const showCalendarLink = Boolean(
    calendar && (calendar.link || googleCalendarSync.status !== "created"),
  );
  const needsAttention =
    staySyncFailed ||
    hasUnknownEstimateDelivery ||
    quoteProcessingFailed ||
    reserveInvoiceNeedsAttention ||
    linkedEstimateNeedsRefresh ||
    contact.status === "differs" ||
    contact.status === "missing" ||
    Boolean(booking.bankPaymentOperation && booking.bankPaymentOperation.status !== "COMPLETED") ||
    Boolean(
      booking.finalPaymentOperation && booking.finalPaymentOperation.status !== "COMPLETED",
    ) ||
    googleCalendarSync.status === "pending" ||
    googleCalendarSync.status === "failed" ||
    (booking.state === "CONFIRMED" && confirmationMail === "failed");
  const paymentOperationNeedsAttention = Boolean(
    booking.bankPaymentOperation &&
    ["UNKNOWN", "BLOCKED", "FAILED"].includes(booking.bankPaymentOperation.status),
  );
  const finalPaymentNeedsAttention = Boolean(
    booking.finalPaymentOperation &&
    ["UNKNOWN", "BLOCKED", "FAILED"].includes(booking.finalPaymentOperation.status),
  );
  const finalInvoice = booking.documents.find((document) => document.type === "FINAL_INVOICE");
  const finalInvoiceDelivery = finalInvoice?.delivery?.status;
  const finalContractDelivery =
    booking.state === "REVIEWING_STAY" ? linkedEstimate?.delivery?.status : undefined;
  const progressSteps = [
    {
      id: "quote",
      status:
        hasUnknownEstimateDelivery || quoteProcessingFailed
          ? "needsAttention"
          : linkedEstimate?.sentAt || linkedEstimate?.delivery?.status === "ACCEPTED"
            ? "done"
            : "pending",
    },
    {
      id: "payment",
      status: paymentOperationNeedsAttention
        ? "needsAttention"
        : !["IN_REVIEW", "AWAITING_PAYMENT"].includes(booking.state)
          ? "done"
          : "pending",
    },
    {
      id: "calendar",
      status:
        googleCalendarSync.status === "failed"
          ? "needsAttention"
          : calendarComplete || ["CANCELLED", "REJECTED"].includes(booking.state)
            ? "done"
            : "pending",
    },
    {
      id: "confirmationMail",
      status:
        confirmationMail === "failed"
          ? "needsAttention"
          : confirmationMail === "sent"
            ? "done"
            : "pending",
    },
    {
      id: "invoice",
      status: reserveInvoiceNeedsAttention
        ? "needsAttention"
        : reserveInvoiceStatus === "reserveInvoiceSent"
          ? "done"
          : "pending",
    },
    {
      id: "finalContract",
      status:
        finalContractDelivery === "FAILED" || finalContractDelivery === "UNKNOWN"
          ? "needsAttention"
          : ["AWAITING_FINAL_PAYMENT", "COMPLETED"].includes(booking.state)
            ? "done"
            : "pending",
    },
    {
      id: "finalPayment",
      status: finalPaymentNeedsAttention
        ? "needsAttention"
        : booking.state === "COMPLETED" ||
            (booking.finalPaymentOperation &&
              !["PREPARED", "CONVERTED", "CONFIGURED", "APPROVED"].includes(
                booking.finalPaymentOperation.stage,
              ))
          ? "done"
          : "pending",
    },
    {
      id: "finalInvoice",
      status:
        finalInvoiceDelivery === "UNKNOWN" || finalInvoiceDelivery === "FAILED"
          ? "needsAttention"
          : finalInvoiceDelivery === "ACCEPTED" || booking.state === "COMPLETED"
            ? "done"
            : "pending",
    },
  ] as const;
  const showProgressChecklist = !["REJECTED", "CANCELLED"].includes(booking.state);
  const lifecycleIndex = (LIFECYCLE_PATH as readonly string[]).indexOf(booking.state);
  const canCancel =
    ["AWAITING_PAYMENT", "CONFIRMED"].includes(booking.state) &&
    (!booking.bankPaymentOperation || booking.bankPaymentOperation.status === "COMPLETED");
  const formatStay = (stay: z.infer<typeof stayDetails>["before"]) =>
    t("operations.stayDetail", {
      start: dateFormat.format(new Date(stay.startDate)),
      end: dateFormat.format(new Date(stay.endDate)),
      headcount: stay.headcount,
    });
  const stayChangeDetail = (details: unknown) => {
    const parsed = stayDetails.safeParse(details);
    return parsed.success
      ? t("operations.stayChange", {
          before: formatStay(parsed.data.before),
          after: formatStay(parsed.data.after),
        })
      : null;
  };
  const stayReviewDetail = (details: unknown) => {
    const parsed = stayReviewDetails.safeParse(details);
    return parsed.success
      ? t("operations.stayReview", {
          before: parsed.data.headcount.before,
          after: parsed.data.headcount.after,
          deposit: t(
            parsed.data.depositCredited ? "operations.depositCredited" : "operations.depositKept",
          ),
          balance: cents(parsed.data.balanceCents) ?? "",
        })
      : null;
  };
  const estimateSent = Boolean(
    linkedEstimate?.sentAt || linkedEstimate?.delivery?.status === "ACCEPTED",
  );
  const canEditStay =
    STAY_EDITABLE_STATES.includes(booking.state) &&
    (!booking.bankPaymentOperation || booking.bankPaymentOperation.status === "COMPLETED") &&
    !(booking.state === "AWAITING_PAYMENT" && booking.payments.length > 0);
  const stayNotices: StayEditorNotice[] = !linkedEstimate
    ? ["noEstimate"]
    : [
        "estimate",
        estimateSent ? "resend" : "noResend",
        ...(booking.state === "AWAITING_PAYMENT" ? ["paymentWindow" as const] : []),
        ...(booking.state === "CONFIRMED" ? ["advanceKept" as const] : []),
      ];
  if (googleCalendarSync.status === "created") stayNotices.push("calendar");
  if (calendar?.link) stayNotices.push("calendarLink");
  const quoteActionLabel = t(
    !linkedEstimate
      ? "actions.generateQuote"
      : linkedEstimateUnsent
        ? "actions.sendQuote"
        : "actions.resendQuote",
  );
  // Calendar and job checks need a lock, so the service re-checks before deleting.
  const canDelete =
    actor.role === "ADMINISTRATOR" &&
    bookingDeletionRefusal({
      state: booking.state,
      paymentCount: booking.payments.length,
      hasBankPaymentOperation: booking.bankPaymentOperation !== null,
      reconciliationProposalCount: 0,
      invoiceIssuanceCount: booking.documentIssuances.length,
      nonEstimateDocumentCount: booking.documents.filter((document) => document.type !== "ESTIMATE")
        .length,
      googleCalendarEventStatus: null,
      activeJobCount: 0,
    }) === null;

  const canReopenStayReview = awaitingFinalPayment;

  const moreActions: BookingMoreActionsItem[] = [
    ...(canReopenStayReview
      ? [
          {
            id: "reopenStayReview",
            label: t("finalSettlement.reopen"),
            title: t("finalSettlement.reopen"),
            description: t("finalSettlement.reopenDescription"),
            content: (
              <DecisionForm
                action={startStayReviewAction}
                bookingRequestId={booking.id}
                label={t("finalSettlement.reopen")}
                variant="secondary"
              />
            ),
          },
        ]
      : []),
    ...(canEditStay
      ? [
          {
            id: "stay",
            label: t("stayEditor.title"),
            title: t("stayEditor.title"),
            description: t("stayEditor.description"),
            icon: <CalendarDays aria-hidden="true" />,
            content: (
              <StayEditor
                action={updateBookingStayAction.bind(
                  null,
                  booking.id,
                  booking.updatedAt.toISOString(),
                )}
                locale={locale}
                notices={stayNotices}
                stay={{
                  startDate: booking.startDate.toISOString().slice(0, 10),
                  endDate: booking.endDate.toISOString().slice(0, 10),
                  headcount: String(booking.headcount),
                }}
              />
            ),
          },
        ]
      : []),
    ...(canChangeCustomer
      ? [
          {
            id: "customer",
            label: t("customerChange.title"),
            title: t("customerChange.title"),
            description: t("customerChange.hint"),
            content: (
              <CustomerChange
                key={booking.customer.taxId}
                bookingRequestId={booking.id}
                lookupAction={findCustomerAction}
                changeAction={changeCustomerAction}
              />
            ),
          },
        ]
      : []),
    ...(estimates !== null
      ? [
          {
            id: "estimates",
            label: t("holdedEstimates.title"),
            title: t("holdedEstimates.title"),
            description: t("holdedEstimates.hint"),
            content:
              estimates.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("holdedEstimates.none")}</p>
              ) : (
                <ul className="flex flex-col gap-2 text-sm">
                  {estimates.map((estimate) => (
                    <li
                      key={estimate.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3"
                    >
                      <span className="min-w-0">
                        <span className="font-medium">
                          {estimate.number ?? t("holdedEstimates.unnumbered")}
                        </span>
                        {estimate.description ? ` · ${estimate.description}` : ""}
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {[estimate.date, cents(estimate.totalCents)].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <ContactSyncButton
                        action={linkEstimateAction}
                        bookingRequestId={booking.id}
                        holdedId={estimate.id}
                        label={t("holdedEstimates.link")}
                        variant="secondary"
                      />
                    </li>
                  ))}
                </ul>
              ),
          },
        ]
      : []),
    ...(canResendQuote && !quoteProcessingFailed
      ? [
          {
            id: "quote",
            label: quoteActionLabel,
            title: quoteActionLabel,
            content: (
              <QuoteResendForm
                action={resendQuoteAction}
                bookingRequestId={booking.id}
                disabled={
                  hasUnknownEstimateDelivery || linkedEstimate?.delivery?.status === "IN_FLIGHT"
                }
                label={quoteActionLabel}
              />
            ),
          },
        ]
      : []),
    ...(showCalendarLink && calendar
      ? [
          {
            id: "calendar",
            label: t("detail.menu.calendar"),
            title: t("detail.menu.calendar"),
            content: (
              <BookingCalendarPanel
                bookingRequestId={booking.id}
                locale={locale}
                canLink={booking.state === "CONFIRMED"}
                view={calendar}
              />
            ),
          },
        ]
      : []),
    ...(booking.state === "IN_REVIEW" && !needsStayRate
      ? [
          {
            id: "approveWithoutEmail",
            label: t("actions.approveWithoutEmail"),
            title: t("actions.approveWithoutEmail"),
            content: (
              <DecisionForm
                action={approveBookingWithoutEmailAction}
                showQuoteProgress
                bookingRequestId={booking.id}
                expectedFrom="IN_REVIEW"
                label={t("actions.approveWithoutEmail")}
                variant="secondary"
              />
            ),
          },
        ]
      : []),
    ...(booking.state === "IN_REVIEW"
      ? [
          {
            id: "reject",
            label: t("actions.reject"),
            title: t("actions.reject"),
            destructive: true,
            content: (
              <DecisionForm
                action={rejectBookingAction}
                bookingRequestId={booking.id}
                expectedFrom="IN_REVIEW"
                label={t("actions.reject")}
                requiresReason
                variant="danger"
              />
            ),
          },
        ]
      : []),
    ...(paymentReminder
      ? [
          {
            id: "paymentReminder",
            label: t("paymentReminder.action"),
            title: t("paymentReminder.title"),
            description: t("paymentReminder.description"),
            icon: <Send aria-hidden="true" />,
            content: (
              <PaymentReminderForm
                action={sendPaymentReminderAction}
                bookingRequestId={booking.id}
                {...paymentReminder}
              />
            ),
          },
        ]
      : []),
    ...(canCancel
      ? [
          {
            id: "cancel",
            label: t("actions.cancel"),
            title: t("actions.cancel"),
            destructive: true,
            content: (
              <DecisionForm
                action={cancelBookingAction}
                bookingRequestId={booking.id}
                label={t("actions.cancel")}
                requiresReason
                variant="danger"
              />
            ),
          },
        ]
      : []),
    ...(canDelete
      ? [
          {
            id: "delete",
            label: t("actions.delete"),
            title: t("actions.delete"),
            description: t("actions.deleteDescription"),
            icon: <Trash2 aria-hidden="true" />,
            destructive: true,
            content: (
              <DecisionForm
                action={deleteBookingAction}
                bookingRequestId={booking.id}
                label={t("actions.deleteConfirm")}
                variant="danger"
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <ConsolePage className="gap-6">
      <header className="flex flex-col gap-3 border-b pb-5">
        <Link href="/bookings" className="text-sm underline">
          {t("detail.back")}
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-2">
            <h1 className="text-3xl font-semibold tracking-tight">{booking.customer.name}</h1>
            <p className="text-sm text-muted-foreground">
              {dateFormat.format(booking.startDate)} – {dateFormat.format(booking.endDate)}
              {" · "}
              {t("queue.people", { count: booking.headcount })}
              {" · "}
              {t(`board.${booking.boardType}`)}
            </p>
            {stayRate ? (
              <p className="text-sm text-muted-foreground">
                {t(`stayRate.${stayRate.source}`, {
                  price: rateMoney.format(Number(stayRate.price)),
                  date: dateTimeFormat.format(new Date(stayRate.capturedAt)),
                })}
                {stayRate.label ? ` · ${stayRate.label}` : null}
                {!stayRate.taxIncluded ? ` · ${t("stayRate.excludingVat")}` : null}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {booking.state === "IN_REVIEW" && !needsStayRate ? (
              <DecisionForm
                action={approveBookingAction}
                showQuoteProgress
                bookingRequestId={booking.id}
                expectedFrom="IN_REVIEW"
                label={t("actions.approve")}
              />
            ) : null}
            {booking.state === "CONFIRMED" ? (
              <DecisionForm
                action={startStayReviewAction}
                bookingRequestId={booking.id}
                label={t("finalSettlement.start")}
              />
            ) : null}
            {["AWAITING_PAYMENT", "REVIEWING_STAY", "AWAITING_FINAL_PAYMENT"].includes(
              booking.state,
            ) ? (
              <Link
                href="#payments-heading"
                className="inline-flex min-h-10 items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {t("detail.openPayments")}
              </Link>
            ) : null}
            {moreActions.length > 0 ? (
              <BookingMoreActions
                label={t("detail.moreActions")}
                closeLabel={t("detail.closeActions")}
                items={moreActions}
              />
            ) : null}
          </div>
        </div>
      </header>

      {needsStayRate ? (
        <section aria-labelledby="stay-rate-heading">
          <Card>
            <CardHeader>
              <CardTitle id="stay-rate-heading">{t("stayRate.reviewTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap items-start justify-between gap-3">
              {stayRateReview?.status === "ready" ? (
                <>
                  <div className="text-sm">
                    <p>{t("stayRate.reviewDescription")}</p>
                    <p className="font-medium tabular-nums">
                      {t("stayRate.current", { price: rateMoney.format(stayRateReview.price) })}
                      {stayRateReview.label ? ` · ${stayRateReview.label}` : null}
                    </p>
                  </div>
                  <DecisionForm
                    action={confirmStayRateAction}
                    bookingRequestId={booking.id}
                    revision={stayRateReview.revision}
                    label={t("stayRate.confirm")}
                  />
                </>
              ) : (
                <p role="alert" className="text-sm">
                  {t("errors.stay_rate_unavailable")}
                </p>
              )}
            </CardContent>
          </Card>
        </section>
      ) : null}

      {needsAttention ? (
        <section aria-labelledby="attention-heading">
          <Card className="border-amber-500/40 bg-amber-50/50 dark:bg-amber-950/10">
            <CardHeader>
              <CardTitle id="attention-heading" className="flex items-center gap-2">
                <TriangleAlert className="size-4 text-amber-600" aria-hidden="true" />
                {t("detail.attention")}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {staySyncFailed ? (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p role="alert" className="text-sm">
                    {lastQuoteEvent?.failureCode === "stay_rate_estimate_unverified"
                      ? t("errors.stay_rate_estimate_unverified")
                      : t("detail.staySyncFailed")}
                  </p>
                  <QuoteResendForm
                    action={retryStaySyncAction}
                    bookingRequestId={booking.id}
                    label={t("detail.retryStaySync")}
                  />
                </div>
              ) : null}
              {hasUnknownEstimateDelivery ? (
                <p role="alert" className="text-sm">
                  {t("detail.deliveryUnknown")}
                </p>
              ) : quoteProcessingFailed ? (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p role="alert" className="text-sm">
                    {t("errors.quote_processing_failed")}
                  </p>
                  <QuoteResendForm
                    action={resendQuoteAction}
                    bookingRequestId={booking.id}
                    disabled={linkedEstimate?.delivery?.status === "IN_FLIGHT"}
                    showProcessingError={false}
                    label={quoteActionLabel}
                  />
                </div>
              ) : null}
              {linkedEstimateNeedsRefresh ? (
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <p role="alert" className="text-sm">
                    {t("detail.incompleteLinkedEstimate")}
                  </p>
                  <ContactSyncButton
                    action={linkEstimateAction}
                    bookingRequestId={booking.id}
                    holdedId={linkedEstimate.holdedId}
                    label={t("detail.refreshLinkedEstimate")}
                    variant="secondary"
                  />
                </div>
              ) : null}
              {reserveInvoiceNeedsAttention && reserveInvoiceStatus ? (
                <p role="alert" className="text-sm">
                  {t(`detail.${reserveInvoiceStatus}`)}
                </p>
              ) : null}
              {contact.status === "differs" || contact.status === "missing" ? (
                <p role="status" className="text-sm">
                  {t(`holdedContact.${contact.status}`)}{" "}
                  <a href="#customer-heading" className="font-medium underline underline-offset-4">
                    {t("detail.openCustomer")}
                  </a>
                </p>
              ) : null}
              {booking.bankPaymentOperation &&
              booking.bankPaymentOperation.status !== "COMPLETED" ? (
                <PaymentOperationStatus
                  operation={booking.bankPaymentOperation}
                  resumeAction={resumeBankPaymentAction}
                />
              ) : null}
              {booking.finalPaymentOperation &&
              booking.finalPaymentOperation.status !== "COMPLETED" ? (
                <PaymentOperationStatus
                  operation={booking.finalPaymentOperation}
                  resumeAction={resumeFinalPaymentAction}
                  final
                />
              ) : null}
              {googleCalendarSync.status === "pending" || googleCalendarSync.status === "failed" ? (
                <BookingCalendarSyncStatus
                  bookingRequestId={booking.id}
                  view={googleCalendarSync}
                  action={retryGoogleCalendarBookingAction}
                />
              ) : null}
              {booking.state === "CONFIRMED" && confirmationMail === "failed" ? (
                <ConfirmationMailStatus
                  bookingRequestId={booking.id}
                  action={resendConfirmationMailAction}
                />
              ) : null}
            </CardContent>
          </Card>
        </section>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-6">
          <section id="customer-heading" aria-labelledby="customer-title">
            <Card>
              <CardHeader>
                <CardTitle id="customer-title">{t("detail.customer")}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">{t("detail.taxId")}</dt>
                  <dd className="break-words">{booking.customer.taxId}</dd>
                  <dt className="text-muted-foreground">{t("detail.email")}</dt>
                  <dd className="break-all">{booking.customer.email}</dd>
                  {booking.customer.phone ? (
                    <>
                      <dt className="text-muted-foreground">{t("detail.phone")}</dt>
                      <dd>{booking.customer.phone}</dd>
                    </>
                  ) : null}
                  {booking.customer.addressLine ? (
                    <>
                      <dt className="text-muted-foreground">{t("detail.address")}</dt>
                      <dd className="break-words">
                        {[
                          booking.customer.addressLine,
                          booking.customer.postalCode,
                          booking.customer.city,
                          booking.customer.province,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </dd>
                    </>
                  ) : null}
                </dl>
                <div className="flex flex-col gap-2 border-t pt-3 text-sm">
                  <p className="font-medium">{t("holdedContact.title")}</p>
                  {contact.status === "no_key" || contact.status === "unavailable" ? (
                    <p className="text-muted-foreground">{t(`holdedContact.${contact.status}`)}</p>
                  ) : null}
                  {contact.status === "missing" ? (
                    <>
                      <ContactSyncButton
                        action={createContactAction}
                        bookingRequestId={booking.id}
                        label={t("holdedContact.create")}
                      />
                    </>
                  ) : null}
                  {contact.status === "matches" ? (
                    <p className="text-green-700 dark:text-green-400">
                      {t("holdedContact.matches")}
                    </p>
                  ) : null}
                  {contact.status === "differs" ? (
                    <>
                      <details className="rounded-md border p-3">
                        <summary className="cursor-pointer font-medium">
                          {t("holdedContact.showDifferences")}
                        </summary>
                        <div className="mt-3 flex flex-col gap-3">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="text-muted-foreground">
                                <th scope="col" className="py-1">
                                  {t("holdedContact.field")}
                                </th>
                                <th scope="col" className="py-1">
                                  {t("holdedContact.ours")}
                                </th>
                                <th scope="col" className="py-1">
                                  {t("holdedContact.theirs")}
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              {contact.differences.map((difference) => (
                                <tr key={difference.field} className="border-t">
                                  <td className="py-1 text-muted-foreground">
                                    {t(`holdedContact.fields.${difference.field}`)}
                                  </td>
                                  <td className="py-1">{difference.ours ?? "—"}</td>
                                  <td className="py-1">{difference.theirs ?? "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <ContactSyncButton
                            action={updateContactAction}
                            bookingRequestId={booking.id}
                            label={t("holdedContact.update")}
                          />
                        </div>
                      </details>
                    </>
                  ) : null}
                </div>
              </CardContent>
            </Card>
          </section>

          <section id="documents-heading" aria-labelledby="documents-title">
            <Card>
              <CardHeader>
                <CardTitle id="documents-title">{t("detail.documents")}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {booking.documents.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("detail.noDocuments")}</p>
                ) : (
                  <ul className="divide-y text-sm">
                    {booking.documents.map((document) => (
                      <li
                        key={document.id}
                        className="flex flex-wrap items-center gap-2 py-3 first:pt-0 last:pb-0"
                      >
                        <span className="font-medium">{t(`documentTypes.${document.type}`)}</span>
                        {document.type === "ESTIMATE" ? (
                          <>
                            <Link
                              href={`/contracts/${document.holdedId}`}
                              className="hover:underline focus-visible:underline"
                            >
                              {document.documentNumber ?? t("detail.openEstimate")}
                            </Link>
                            <a
                              href={holdedEstimateUrl(document.holdedId)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-muted-foreground hover:underline focus-visible:underline"
                            >
                              {t("detail.openInHolded")}
                              <ExternalLink className="size-3.5" aria-hidden="true" />
                            </a>
                          </>
                        ) : (
                          <>
                            {document.documentNumber ? (
                              <span>{document.documentNumber}</span>
                            ) : (
                              <span className="text-muted-foreground">
                                {t("detail.unnumberedDocument")}
                              </span>
                            )}
                            <a
                              href={holdedInvoiceUrl(document.holdedId)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-muted-foreground hover:underline focus-visible:underline"
                            >
                              {t("detail.openInHolded")}
                              <ExternalLink className="size-3.5" aria-hidden="true" />
                            </a>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {reserveInvoiceStatus && !reserveInvoiceNeedsAttention ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {t(`detail.${reserveInvoiceStatus}`)}
                  </p>
                ) : null}
                <HoldedDocumentLookup bookingRequestId={booking.id} />
              </CardContent>
            </Card>
          </section>
        </div>

        <section aria-labelledby="progress-heading" className="min-w-0">
          <Card>
            <CardHeader>
              <CardTitle id="progress-heading">{t("detail.progress.title")}</CardTitle>
            </CardHeader>
            <CardContent>
              <BookingLifecycleStates
                title={t("detail.lifecycle.title")}
                currentLabel={t("detail.lifecycle.current")}
                completedLabel={t("detail.lifecycle.completed")}
                alternativesLabel={t("detail.lifecycle.alternatives")}
                items={LIFECYCLE_PATH.map((state, index) => ({
                  state,
                  label: t(`states.${state}`),
                  description: t(`detail.lifecycle.descriptions.${state}`),
                  infoLabel: t("detail.lifecycle.explain", { state: t(`states.${state}`) }),
                  status:
                    lifecycleIndex < 0
                      ? "upcoming"
                      : index < lifecycleIndex ||
                          (state === "COMPLETED" && lifecycleIndex === index)
                        ? "completed"
                        : index === lifecycleIndex
                          ? "current"
                          : "upcoming",
                  steps: showProgressChecklist
                    ? progressSteps
                        .filter((step) => STEP_STATE[step.id] === state)
                        .map((step) => ({
                          id: step.id,
                          label: t(`detail.progress.${step.id}`),
                          status: step.status,
                          statusLabel: t(`detail.progress.${step.status}`),
                        }))
                    : [],
                }))}
                alternatives={(["REJECTED", "CANCELLED"] as const).map((state) => ({
                  state,
                  label: t(`states.${state}`),
                  description: t(`detail.lifecycle.descriptions.${state}`),
                  infoLabel: t("detail.lifecycle.explain", { state: t(`states.${state}`) }),
                  status: state === booking.state ? "current" : "upcoming",
                  steps: [],
                }))}
              />
            </CardContent>
          </Card>
        </section>

        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <section id="payments-heading" aria-labelledby="payments-title">
            <Card>
              <CardHeader>
                <CardTitle id="payments-title">{t("detail.payments")}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-5">
                {linkedEstimateNeedsRefresh ? null : amountToConfirm === null ? (
                  <p className="text-sm text-muted-foreground">{t("detail.pendingQuote")}</p>
                ) : (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-sm font-medium">{t("detail.amounts")}</h3>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted-foreground">{t("detail.advance")}</dt>
                      <dd>
                        {booking.state === "AWAITING_PAYMENT" &&
                        !booking.bankPaymentOperation &&
                        booking.advanceCents !== null ? (
                          <AdvanceEditor
                            action={updateAdvanceAction}
                            bookingRequestId={booking.id}
                            amountLabel={cents(booking.advanceCents) ?? ""}
                            defaultAmount={(booking.advanceCents / 100).toFixed(2)}
                          />
                        ) : (
                          cents(booking.advanceCents)
                        )}
                      </dd>
                      <dt className="text-muted-foreground">{t("detail.deposit")}</dt>
                      <dd>{cents(booking.depositCents)}</dd>
                      <dt className="text-muted-foreground">{t("detail.toConfirm")}</dt>
                      <dd className="font-medium">{cents(amountToConfirm)}</dd>
                      {booking.paymentDueAt ? (
                        <>
                          <dt className="text-muted-foreground">{t("detail.paymentDue")}</dt>
                          <dd>{dateFormat.format(booking.paymentDueAt)}</dd>
                        </>
                      ) : null}
                    </dl>
                  </div>
                )}
                {booking.state === "REVIEWING_STAY" ? (
                  <div className="flex flex-col gap-3 rounded-lg border p-4">
                    <h3 className="text-sm font-medium">{t("finalSettlement.title")}</h3>
                    {finalSettlementTerms?.status === "ready" &&
                    booking.advanceCents !== null &&
                    booking.depositCents !== null ? (
                      <FinalSettlementForm
                        key={finalSettlementTerms.revision}
                        action={sendFinalContractAction}
                        bookingRequestId={booking.id}
                        terms={finalSettlementTerms}
                        advanceCents={booking.advanceCents}
                        depositCents={booking.depositCents}
                        retryWarning={
                          finalContractDelivery === "FAILED" || finalContractDelivery === "UNKNOWN"
                        }
                      />
                    ) : (
                      <p role="alert" className="text-sm">
                        {t(
                          `errors.${finalSettlementTerms?.status === "error" ? finalSettlementTerms.reason : "final_missing_terms"}`,
                        )}
                      </p>
                    )}
                  </div>
                ) : null}
                {booking.finalBalanceCents !== null &&
                booking.finalStayTotalCents !== null &&
                ["AWAITING_FINAL_PAYMENT", "COMPLETED"].includes(booking.state) ? (
                  <div className="flex flex-col gap-2">
                    <h3 className="text-sm font-medium">{t("finalSettlement.summary")}</h3>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                      {booking.finalUnits !== null ? (
                        <>
                          <dt className="text-muted-foreground">{t("finalSettlement.units")}</dt>
                          <dd>{booking.finalUnits}</dd>
                        </>
                      ) : booking.finalHeadcount !== null ? (
                        <>
                          <dt className="text-muted-foreground">
                            {t("finalSettlement.headcount")}
                          </dt>
                          <dd>{booking.finalHeadcount}</dd>
                        </>
                      ) : null}
                      <dt className="text-muted-foreground">{t("finalSettlement.stayTotal")}</dt>
                      <dd>{cents(booking.finalStayTotalCents)}</dd>
                      <dt className="text-muted-foreground">{t("finalSettlement.houseClean")}</dt>
                      <dd>
                        {t(
                          booking.depositCredited
                            ? "finalSettlement.depositCredited"
                            : "finalSettlement.depositKept",
                        )}
                      </dd>
                      <dt className="text-muted-foreground">{t("finalSettlement.balance")}</dt>
                      <dd className="font-medium">{cents(booking.finalBalanceCents)}</dd>
                    </dl>
                  </div>
                ) : null}
                {awaitingFinalPayment ? (
                  <BookingPaymentCandidates
                    bookingRequestId={booking.id}
                    candidates={paymentCandidates}
                    confirmAction={confirmFinalPaymentCandidateAction}
                    final
                  />
                ) : null}
                {booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation ? (
                  <BookingPaymentCandidates
                    bookingRequestId={booking.id}
                    candidates={paymentCandidates}
                    confirmAction={confirmBookingPaymentCandidateAction}
                    dismissAction={dismissBookingPaymentCandidateAction}
                  />
                ) : null}
                <div className="flex flex-col gap-2">
                  <h3 className="text-sm font-medium">{t("detail.recordedPayments")}</h3>
                  {booking.payments.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("detail.noPayments")}</p>
                  ) : (
                    <ul className="divide-y text-sm">
                      {booking.payments.map((payment) => (
                        <li key={payment.id} className="py-2 first:pt-0 last:pb-0">
                          {cents(payment.amountCents)} · {dateFormat.format(payment.receivedAt)}
                          {payment.reference ? ` · ${payment.reference}` : ""}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation ? (
                  <details className="rounded-lg border p-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      {t("actions.recordPayment")}
                    </summary>
                    <div className="mt-4">
                      <PaymentForm action={recordPaymentAction} bookingRequestId={booking.id} />
                    </div>
                  </details>
                ) : null}
              </CardContent>
            </Card>
          </section>

          <Card>
            <CardContent className="pt-4">
              <BookingHistory
                operations={[
                  ...booking.operationEvents.map((event) => ({
                    id: event.id,
                    type: event.type,
                    failureCode: event.failureCode,
                    createdAt: event.createdAt.toISOString(),
                    timeLabel: dateTimeFormat.format(event.createdAt),
                    actorLabel: event.actor?.name ?? null,
                    detail:
                      event.type === "STAY_CHANGED"
                        ? stayChangeDetail(event.details)
                        : event.type === "STAY_REVIEWED"
                          ? stayReviewDetail(event.details)
                          : null,
                  })),
                  ...(calendarCreation
                    ? [
                        {
                          id: `google-calendar:${calendarCreation.id}`,
                          type: "GOOGLE_CALENDAR_EVENT_CREATED",
                          createdAt: calendarCreation.createdAt.toISOString(),
                          timeLabel: dateTimeFormat.format(calendarCreation.createdAt),
                          actorLabel:
                            calendarCreation.actor?.name ?? calendarCreation.actor?.email ?? null,
                          failureCode: null,
                        },
                      ]
                    : []),
                ]}
                lifecycle={booking.auditEvents.map((event) => ({
                  id: event.id,
                  toState: event.toState,
                  reason: event.reason,
                  createdAt: event.createdAt.toISOString(),
                  timeLabel: dateTimeFormat.format(event.createdAt),
                  actorLabel:
                    event.actor?.name ??
                    event.actor?.email ??
                    (event.fromState === "EXPIRED" && event.toState === "AWAITING_PAYMENT"
                      ? t("detail.expiryRetired")
                      : t("detail.systemActor")),
                }))}
              />
            </CardContent>
          </Card>
        </div>
      </div>
    </ConsolePage>
  );
}
