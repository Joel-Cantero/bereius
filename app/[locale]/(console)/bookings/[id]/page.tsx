import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ExternalLink, TriangleAlert } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { noIndexMetadata } from "@/lib/seo";
import { holdedEstimateUrl } from "@/lib/holded/links";
import {
  confirmBookingPaymentCandidateAction,
  resumeBankPaymentAction,
  dismissBookingPaymentCandidateAction,
} from "@/modules/banking/actions/reconciliation";
import { BookingPaymentCandidates } from "@/modules/banking/components/booking-payment-candidates";
import { PaymentOperationStatus } from "@/modules/banking/components/payment-operation-status";
import { listBookingPaymentCandidates } from "@/modules/banking/services/queries";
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
  cancelBookingAction,
  recordPaymentAction,
  rejectBookingAction,
  updateAdvanceAction,
  updateBookingStayAction,
} from "@/modules/booking/actions/decisions";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import { ContactSyncButton } from "@/modules/booking/components/contact-sync";
import { CustomerChange } from "@/modules/booking/components/customer-change";
import { resendQuoteAction } from "@/modules/booking/actions/quotes";
import { AdvanceEditor, DecisionForm, PaymentForm, QuoteResendForm } from "@/modules/booking/components/decision-forms";
import { BookingStateBadge } from "@/modules/booking/components/state-badge";
import { StayEditor } from "@/modules/booking/components/stay-editor";
import { BookingHistory } from "@/modules/booking/components/history";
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
import { retryGoogleCalendarBookingAction } from "@/modules/calendar/actions/booking-sync";
import { BookingCalendarSyncStatus } from "@/modules/calendar/components/booking-calendar-sync-status";
import { ConsolePage } from "@/components/console-page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Check, Circle, Dot } from "lucide-react";

const bookingProgress = ["IN_REVIEW", "AWAITING_PAYMENT", "CONFIRMED", "INVOICED", "COMPLETED"] as const;

interface BookingDetailPageProps {
  params: Promise<{ locale: string; id: string }>;
}

export async function generateMetadata({
  params,
}: BookingDetailPageProps): Promise<Metadata> {
  const locale = parseLoginLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "Bookings.detail" });

  return noIndexMetadata({ title: t("title"), description: t("description") });
}

export default async function BookingDetailPage({ params }: BookingDetailPageProps) {
  const { locale: rawLocale, id } = await params;
  const locale = parseLoginLocale(rawLocale);
  setRequestLocale(locale);

  try {
    await requireBookingActor();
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
  const dateTimeFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
  const cents = (value: number | null) => (value === null ? null : money.format(value / 100));

  const amountToConfirm =
    booking.advanceCents !== null && booking.depositCents !== null
      ? booking.advanceCents + booking.depositCents
      : null;

  const [contact, paymentCandidates, googleCalendarSync, confirmationMail] = await Promise.all([
    inspectCustomerContact(booking.id),
    booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation
      ? listBookingPaymentCandidates(booking.id)
      : Promise.resolve([]),
    getGoogleCalendarBookingSyncView(booking.id),
    getBookingConfirmationMailStatus(booking.id),
  ]);
  const linkedEstimate = booking.documents.find(
    (document) => document.type === "ESTIMATE",
  );
  const linkedEstimateId = linkedEstimate?.holdedId ?? null;
  const linkedEstimateNeedsRefresh =
    booking.state === "AWAITING_PAYMENT" &&
    linkedEstimate !== undefined &&
    amountToConfirm === null;
  const hasUnknownEstimateDelivery = booking.documents.some(
    (document) =>
      document.type === "ESTIMATE" && document.delivery?.status === "UNKNOWN",
  );
  const reserveInvoiceIssuance = booking.documentIssuances[0];
  const reserveInvoiceDelivery = booking.documents.find(
    (document) => document.type === "RESERVE_INVOICE",
  )?.delivery;
  const reserveInvoiceStatus = !reserveInvoiceIssuance
    ? null
    : reserveInvoiceIssuance.status === "BLOCKED"
      ? "reserveInvoiceBlocked"
      : reserveInvoiceIssuance.status === "UNKNOWN"
        ? "reserveInvoiceUnknown"
        : reserveInvoiceIssuance.status === "ISSUED" &&
            reserveInvoiceDelivery?.status === "UNKNOWN"
          ? "reserveInvoiceDeliveryUnknown"
          : reserveInvoiceIssuance.status === "ISSUED" &&
              reserveInvoiceDelivery?.status === "ACCEPTED"
            ? "reserveInvoiceSent"
            : "reserveInvoiceProcessing";
  const reserveInvoiceNeedsAttention =
    reserveInvoiceStatus === "reserveInvoiceBlocked" ||
    reserveInvoiceStatus === "reserveInvoiceUnknown" ||
    reserveInvoiceStatus === "reserveInvoiceDeliveryUnknown";
  const canResendQuote = (!booking.bankPaymentOperation || booking.bankPaymentOperation.status === "COMPLETED") &&
    booking.state === "AWAITING_PAYMENT";
  const linkedEstimateUnsent =
    linkedEstimate !== undefined && !linkedEstimate.sentAt && !linkedEstimate.delivery;
  const lastQuoteEvent = booking.operationEvents.findLast((event) =>
    event.type === "QUOTE_REQUESTED" || event.type === "QUOTE_FAILED" ||
    event.type === "ESTIMATE_APPROVED" || event.type === "DELIVERY_ACCEPTED"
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

  const calendarCreation = booking.googleCalendarEvent && booking.googleCalendarEvent.status !== "PENDING"
    ? booking.auditEvents.find((event) => event.toState === "CONFIRMED")
    : undefined;
  const calendarComplete = Boolean(calendar?.link || googleCalendarSync.status === "created");
  // An event this app created in Google Calendar already reserves the dates, so a manual link is redundant.
  const showCalendarLink = Boolean(calendar && (calendar.link || googleCalendarSync.status !== "created"));
  const invoiceComplete = reserveInvoiceIssuance?.status === "ISSUED";
  const nextAction =
    booking.state === "IN_REVIEW" ? "review"
      : booking.state === "AWAITING_PAYMENT" ? "payment"
        : booking.state === "CONFIRMED" && !calendarComplete ? "calendar"
          : ["CONFIRMED", "INVOICED"].includes(booking.state) && !invoiceComplete ? "invoice"
            : "complete";
  const nextActionHref =
    nextAction === "review" ? "#booking-actions"
      : nextAction === "payment" ? "#payment-candidates"
        : nextAction === "calendar" ? "#booking-calendar-heading"
          : "#documents-heading";
  const workflow = booking.state === "REJECTED" || booking.state === "CANCELLED"
    ? [booking.state]
    : bookingProgress;
  const currentStep = workflow.findIndex((state) => state === booking.state);

  return (
    <ConsolePage className="gap-6">
      <header className="flex flex-col gap-3 border-b pb-5">
        <Link href="/bookings" className="text-sm underline">
          {t("detail.back")}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-2">
            <h1 className="text-3xl font-semibold tracking-tight">{booking.customer.name}</h1>
            <p className="text-sm text-muted-foreground">
              {dateFormat.format(booking.startDate)} – {dateFormat.format(booking.endDate)}
              {" · "}{t("queue.people", { count: booking.headcount })}
              {" · "}{t(`board.${booking.boardType}`)}
            </p>
          </div>
          <BookingStateBadge
            state={booking.state}
            label={t(`states.${booking.state}`)}
          />
        </div>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>{t("detail.workflow.title")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ol aria-label={t("detail.workflow.title")} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {workflow.map((state, index) => {
              const active = state === booking.state;
              const complete = index < currentStep;
              const Icon = complete ? Check : active ? Dot : Circle;
              return (
                <li
                  key={state}
                  aria-current={active ? "step" : undefined}
                  className={`flex min-w-0 items-center gap-2 rounded-lg border p-3 text-sm ${
                    active ? "border-primary bg-primary/5 font-medium" : "border-border"
                  }`}
                >
                  <Icon aria-hidden="true" className={complete ? "size-4 shrink-0 text-primary" : "size-4 shrink-0 text-muted-foreground"} />
                  <span>{t(`states.${state}`)}</span>
                </li>
              );
            })}
          </ol>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle>{t("detail.nextAction.title")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center justify-between gap-4">
          <p className="max-w-3xl text-sm text-muted-foreground">
            {t(`detail.nextAction.${nextAction}`)}
          </p>
          <Link
            href={nextActionHref}
            className="inline-flex min-h-10 items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {t("detail.nextAction.open")}
          </Link>
        </CardContent>
      </Card>

      <nav
        aria-label={t("detail.sectionNavigation.label")}
        className="flex flex-wrap gap-2 border-b pb-3"
      >
        {[
          ["summary", "#stay-heading"],
          ...(showCalendarLink ? [["calendar", "#booking-calendar-heading"]] : []),
          ["documents", "#documents-heading"],
          ["payments", "#payments-heading"],
          ["history", "#history-heading"],
        ].map(([key, href]) => (
          <Link
            key={key}
            href={href}
            className="rounded-full px-3 py-1.5 text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {t(`detail.sectionNavigation.${key}`)}
          </Link>
        ))}
      </nav>

      <section aria-labelledby="stay-heading" className="flex flex-col gap-2">
        <h2 id="stay-heading" className="text-lg font-medium">
          {t("detail.stay")}
        </h2>
        <p className="text-sm">
          {dateFormat.format(booking.startDate)} – {dateFormat.format(booking.endDate)},{" "}
          {t("queue.people", { count: booking.headcount })},{" "}
          {t(`board.${booking.boardType}`)}
        </p>
        {booking.state === "IN_REVIEW" && booking.documents.length === 0 ? (
          <StayEditor
            action={updateBookingStayAction.bind(null, booking.id, booking.updatedAt.toISOString())}
            stay={{
              startDate: booking.startDate.toISOString().slice(0, 10),
              endDate: booking.endDate.toISOString().slice(0, 10),
              headcount: String(booking.headcount),
            }}
          />
        ) : null}
      </section>

      {calendar && showCalendarLink ? <BookingCalendarPanel bookingRequestId={booking.id} locale={locale} canLink={booking.state === "CONFIRMED"} view={calendar} /> : null}
      {googleCalendarSync.status !== "none" ? (
        <BookingCalendarSyncStatus
          bookingRequestId={booking.id}
          view={googleCalendarSync}
          action={retryGoogleCalendarBookingAction}
        />
      ) : null}
      {booking.state === "CONFIRMED" && confirmationMail === "failed" ? (
        <ConfirmationMailStatus bookingRequestId={booking.id} action={resendConfirmationMailAction} />
      ) : null}

      <section aria-labelledby="customer-heading" className="flex flex-col gap-1">
        <h2 id="customer-heading" className="text-lg font-medium">
          {t("detail.customer")}
        </h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{t("detail.taxId")}</dt>
          <dd>{booking.customer.taxId}</dd>
          <dt className="text-muted-foreground">{t("detail.email")}</dt>
          <dd>{booking.customer.email}</dd>
          {booking.customer.phone ? (
            <>
              <dt className="text-muted-foreground">{t("detail.phone")}</dt>
              <dd>{booking.customer.phone}</dd>
            </>
          ) : null}
          {booking.customer.addressLine ? (
            <>
              <dt className="text-muted-foreground">{t("detail.address")}</dt>
              <dd>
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

        <div className="flex flex-col gap-2 rounded-md border p-3 text-sm">
          <p className="font-medium">{t("holdedContact.title")}</p>

          {contact.status === "no_key" || contact.status === "unavailable" ? (
            <p className="text-muted-foreground">{t(`holdedContact.${contact.status}`)}</p>
          ) : null}

          {contact.status === "missing" ? (
            <>
              <p className="text-muted-foreground">{t("holdedContact.missing")}</p>
              <ContactSyncButton
                action={createContactAction}
                bookingRequestId={booking.id}
                label={t("holdedContact.create")}
              />
            </>
          ) : null}

          {contact.status === "matches" ? (
            <p className="text-green-700 dark:text-green-400">{t("holdedContact.matches")}</p>
          ) : null}

          {contact.status === "differs" ? (
            <>
              <p className="text-amber-700 dark:text-amber-400">{t("holdedContact.differs")}</p>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="text-muted-foreground">
                    <th scope="col" className="py-1">{t("holdedContact.field")}</th>
                    <th scope="col" className="py-1">{t("holdedContact.ours")}</th>
                    <th scope="col" className="py-1">{t("holdedContact.theirs")}</th>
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
            </>
          ) : null}
        </div>

        {canChangeCustomer ? (
          <CustomerChange
            // Remounting on a new customer clears the previous search.
            key={booking.customer.taxId}
            bookingRequestId={booking.id}
            lookupAction={findCustomerAction}
            changeAction={changeCustomerAction}
          />
        ) : null}
      </section>

      {estimates !== null ? (
        <section aria-labelledby="estimates-heading" className="flex flex-col gap-2">
          <h2 id="estimates-heading" className="text-lg font-medium">
            {t("holdedEstimates.title")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("holdedEstimates.hint")}</p>

          {estimates.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("holdedEstimates.none")}</p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {estimates.map((estimate) => (
                <li
                  key={estimate.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2"
                >
                  <span>
                    <span className="font-medium">
                      {estimate.number ?? t("holdedEstimates.unnumbered")}
                    </span>
                    {estimate.description ? ` · ${estimate.description}` : ""}
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {[estimate.date, cents(estimate.totalCents)]
                        .filter(Boolean)
                        .join(" · ")}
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
          )}
        </section>
      ) : null}

      <section aria-labelledby="amounts-heading" className="flex flex-col gap-1">
        <h2 id="amounts-heading" className="text-lg font-medium">
          {t("detail.amounts")}
        </h2>
        {linkedEstimateNeedsRefresh ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">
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
        ) : amountToConfirm === null ? (
          <p className="text-sm text-muted-foreground">{t("detail.pendingQuote")}</p>
        ) : (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t("detail.advance")}</dt>
            <dd>
              {booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation && booking.advanceCents !== null ? (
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
        )}
      </section>

      {booking.bankPaymentOperation ? <PaymentOperationStatus operation={booking.bankPaymentOperation} resumeAction={resumeBankPaymentAction} /> : null}
      {booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation ? (
        <div id="payment-candidates">
          <BookingPaymentCandidates
            bookingRequestId={booking.id}
            candidates={paymentCandidates}
            confirmAction={confirmBookingPaymentCandidateAction}
            dismissAction={dismissBookingPaymentCandidateAction}
          />
        </div>
      ) : null}

      <section aria-labelledby="documents-heading" className="flex flex-col gap-1">
        <h2 id="documents-heading" className="text-lg font-medium">
          {t("detail.documents")}
        </h2>
        {hasUnknownEstimateDelivery ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t("detail.deliveryUnknown")}
          </p>
        ) : quoteProcessingFailed ? (
          <p
            role="alert"
            className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
          >
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            {t("errors.quote_processing_failed")}
          </p>
        ) : null}
        {reserveInvoiceStatus ? (
          <p
            role={reserveInvoiceNeedsAttention ? "alert" : "status"}
            className={
              reserveInvoiceNeedsAttention
                ? "flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100"
                : "text-sm text-muted-foreground"
            }
          >
            {reserveInvoiceNeedsAttention ? (
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            ) : null}
            {t(`detail.${reserveInvoiceStatus}`)}
          </p>
        ) : null}
        {booking.documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("detail.noDocuments")}</p>
        ) : (
          <ul className="text-sm">
            {booking.documents.filter((document) => document.type === "ESTIMATE" || document.documentNumber).map((document) => (
              <li key={document.id}>
                {t(`documentTypes.${document.type}`)}
                {document.type === "ESTIMATE" ? (
                  <>
                    {" · "}
                    <Link
                      href={`/contracts/${document.holdedId}`}
                      className="hover:underline focus-visible:underline"
                    >
                      {document.documentNumber ?? t("detail.openEstimate")}
                    </Link>
                    {" · "}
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
                ) : document.documentNumber ? (
                  ` · ${document.documentNumber}`
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canResendQuote ? (
          <QuoteResendForm
            action={resendQuoteAction}
            bookingRequestId={booking.id}
            disabled={hasUnknownEstimateDelivery || linkedEstimate?.delivery?.status === "IN_FLIGHT"}
            showProcessingError={!quoteProcessingFailed}
            label={t(!linkedEstimate ? "actions.generateQuote" : linkedEstimateUnsent ? "actions.sendQuote" : "actions.resendQuote")}
          />
        ) : null}
      </section>

      <section aria-labelledby="payments-heading" className="flex flex-col gap-1">
        <h2 id="payments-heading" className="text-lg font-medium">
          {t("detail.payments")}
        </h2>
        {booking.payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("detail.noPayments")}</p>
        ) : (
          <ul className="text-sm">
            {booking.payments.map((payment) => (
              <li key={payment.id}>
                {cents(payment.amountCents)} · {dateFormat.format(payment.receivedAt)}
                {payment.reference ? ` · ${payment.reference}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="booking-actions" aria-labelledby="actions-heading" className="flex flex-col gap-4">
        <h2 id="actions-heading" className="sr-only">
          {t("detail.title")}
        </h2>

        {booking.state === "IN_REVIEW" ? (
          <DecisionForm
            action={approveBookingAction}
            showQuoteProgress
            bookingRequestId={booking.id}
            expectedFrom="IN_REVIEW"
            label={t("actions.approve")}
          />
        ) : null}

        {booking.state === "IN_REVIEW" ? (
          <DecisionForm
            action={approveBookingWithoutEmailAction}
            showQuoteProgress
            bookingRequestId={booking.id}
            expectedFrom="IN_REVIEW"
            label={t("actions.approveWithoutEmail")}
            variant="secondary"
          />
        ) : null}

        {booking.state === "IN_REVIEW" ? (
          <DecisionForm
            action={rejectBookingAction}
            bookingRequestId={booking.id}
            expectedFrom={booking.state}
            label={t("actions.reject")}
            requiresReason
            variant="danger"
          />
        ) : null}

        {booking.state === "AWAITING_PAYMENT" && !booking.bankPaymentOperation ? (
          <PaymentForm action={recordPaymentAction} bookingRequestId={booking.id} />
        ) : null}

        {["AWAITING_PAYMENT", "CONFIRMED"].includes(booking.state) &&
          (!booking.bankPaymentOperation || booking.bankPaymentOperation.status === "COMPLETED") ? (
          <details className="rounded-lg border p-4">
            <summary className="cursor-pointer text-sm font-medium">{t("detail.moreActions")}</summary>
            <div className="mt-4 max-w-md">
              <DecisionForm
                action={cancelBookingAction}
                bookingRequestId={booking.id}
                label={t("actions.cancel")}
                requiresReason
                variant="danger"
              />
            </div>
          </details>
        ) : null}
      </section>

      <BookingHistory
        operations={[
          ...booking.operationEvents.map((event) => ({
            id: event.id, type: event.type, failureCode: event.failureCode,
            createdAt: event.createdAt.toISOString(), timeLabel: dateTimeFormat.format(event.createdAt),
            actorLabel: event.actor?.name ?? null,
          })),
          ...(calendarCreation ? [{
            id: `google-calendar:${calendarCreation.id}`, type: "GOOGLE_CALENDAR_EVENT_CREATED",
            createdAt: calendarCreation.createdAt.toISOString(), timeLabel: dateTimeFormat.format(calendarCreation.createdAt),
            actorLabel: calendarCreation.actor?.name ?? calendarCreation.actor?.email ?? null, failureCode: null,
          }] : []),
        ]}
        lifecycle={booking.auditEvents.map((event) => ({
          id: event.id, toState: event.toState, reason: event.reason,
          createdAt: event.createdAt.toISOString(), timeLabel: dateTimeFormat.format(event.createdAt),
          actorLabel: event.actor?.name ?? event.actor?.email ?? (
            event.fromState === "EXPIRED" && event.toState === "AWAITING_PAYMENT"
              ? t("detail.expiryRetired")
              : t("detail.systemActor")
          ),
        }))}
      />
    </ConsolePage>
  );
}
