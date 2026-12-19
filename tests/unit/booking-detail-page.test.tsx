import { render as renderTree, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";
import caMessages from "@/messages/ca.json";
import { BookingHistory } from "@/modules/booking/components/history";

function render(tree: React.ReactNode, locale = "en", messages = enMessages) {
  return renderTree(
    <NextIntlClientProvider locale={locale} messages={messages}>{tree}</NextIntlClientProvider>,
  );
}

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getBookingDetail: vi.fn(),
  listBookingPaymentCandidates: vi.fn(),
  inspectCustomerContact: vi.fn(),
  requireBookingActor: vi.fn(),
  getTranslations: vi.fn(),
  setRequestLocale: vi.fn(),
  hasFailedStaySync: vi.fn(async () => false),
}));

function translate(key: string, messages = enMessages, values?: Record<string, string>) {
  const value = key.split(".").reduce<unknown>((current, segment) => {
    if (!current || typeof current !== "object") return undefined;
    return (current as Record<string, unknown>)[segment];
  }, messages.Bookings);
  if (typeof value !== "string") throw new Error(`Missing Bookings.${key}`);
  return value.replace(/\{(\w+)\}/g, (match, name: string) => values?.[name] ?? match);
}

vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("next-intl/server", () => ({
  getTranslations: mocks.getTranslations,
  setRequestLocale: mocks.setRequestLocale,
}));
vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  Link: ({ href, children, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/modules/calendar/services/links", () => ({ getBookingCalendar: vi.fn(async () => null) }));
vi.mock("@/modules/calendar/services/booking-sync", () => ({
  getGoogleCalendarBookingSyncView: vi.fn(async () => ({ status: "none", lastFailureCode: null, eventId: null })),
}));
vi.mock("@/modules/calendar/actions/booking-sync", () => ({ retryGoogleCalendarBookingAction: vi.fn() }));
vi.mock("@/lib/holded/links", () => ({
  holdedEstimateUrl: (id: string) => `https://holded.example/estimate/${id}`,
}));
vi.mock("@/modules/booking/authorization", () => ({
  AuthorizationError: class AuthorizationError extends Error {},
  requireBookingActor: mocks.requireBookingActor,
}));
vi.mock("@/modules/booking/services/contact-sync", () => ({
  inspectCustomerContact: mocks.inspectCustomerContact,
}));
vi.mock("@/modules/booking/services/queries", () => ({
  getBookingDetail: mocks.getBookingDetail,
}));
vi.mock("@/modules/banking/services/queries", () => ({
  listBookingPaymentCandidates: mocks.listBookingPaymentCandidates,
}));
vi.mock("@/modules/banking/actions/reconciliation", () => ({
  confirmBookingPaymentCandidateAction: vi.fn(),
  resumeBankPaymentAction: vi.fn(),
  dismissBookingPaymentCandidateAction: vi.fn(),
}));
vi.mock("@/modules/booking/actions/contact", () => ({
  changeCustomerAction: vi.fn(),
  createContactAction: vi.fn(),
  findCustomerAction: vi.fn(),
  linkEstimateAction: vi.fn(),
  updateContactAction: vi.fn(),
}));
vi.mock("@/modules/booking/actions/decisions", () => ({
  approveBookingAction: vi.fn(),
  approveBookingWithoutEmailAction: vi.fn(),
  cancelBookingAction: vi.fn(),
  recordPaymentAction: vi.fn(),
  rejectBookingAction: vi.fn(),
  updateAdvanceAction: vi.fn(),
  updateBookingStayAction: vi.fn(),
  retryStaySyncAction: vi.fn(),
}));
vi.mock("@/modules/booking/services/stay-change", () => ({
  STAY_EDITABLE_STATES: ["IN_REVIEW", "AWAITING_PAYMENT", "CONFIRMED", "INVOICED"],
  hasFailedStaySync: mocks.hasFailedStaySync,
}));
vi.mock("@/modules/booking/actions/quotes", () => ({ resendQuoteAction: vi.fn() }));
vi.mock("@/modules/booking/actions/confirmation-mail", () => ({ resendConfirmationMailAction: vi.fn() }));
vi.mock("@/modules/booking/services/mail", () => ({ getBookingConfirmationMailStatus: vi.fn(async () => "none") }));

import BookingDetailPage from "@/app/[locale]/(console)/bookings/[id]/page";

async function openAction(user: ReturnType<typeof userEvent.setup>, action: string, messages = enMessages) {
  await user.click(screen.getByRole("button", { name: messages.Bookings.detail.moreActions }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
  return within(await screen.findByRole("dialog", { name: action }));
}

function bookingWithDelivery(status: "ACCEPTED" | "UNKNOWN") {
  return {
    id: "booking-1",
    state: "COMPLETED",
    boardType: "FULL_BOARD",
    startDate: new Date("2027-05-10T00:00:00.000Z"),
    endDate: new Date("2027-05-12T00:00:00.000Z"),
    headcount: 30,
    updatedAt: new Date("2026-12-18T12:00:00.000Z"),
    advanceCents: 20_000,
    depositCents: 10_000,
    paymentDueAt: null,
    customer: {
      name: "Example organisation",
      taxId: "B12345678",
      email: "fiscal@example.test",
      phone: null,
      addressLine: null,
      postalCode: null,
      city: null,
      province: null,
    },
    documents: [
      {
        id: "document-1",
        type: "ESTIMATE",
        holdedId: "estimate-1",
        documentNumber: "P-1",
        delivery: { status },
      },
    ],
    documentIssuances: [],
    payments: [],
    auditEvents: [],
    operationEvents: [],
  };
}

function bookingWithReserveInvoice(
  issuanceStatus: "PREPARED" | "ISSUED" | "BLOCKED" | "UNKNOWN" | null,
  deliveryStatus?: "ACCEPTED" | "UNKNOWN",
  sentAt: Date | null = null,
) {
  const booking = bookingWithDelivery("ACCEPTED");
  return {
    ...booking,
    documents:
      issuanceStatus === "ISSUED" || deliveryStatus || sentAt
        ? [
            ...booking.documents,
            {
              id: "document-2",
              type: "RESERVE_INVOICE",
              holdedId: "invoice-1",
              documentNumber: issuanceStatus ? "F-1" : null,
              delivery: deliveryStatus ? { status: deliveryStatus } : null,
              sentAt,
            },
          ]
        : booking.documents,
    documentIssuances: issuanceStatus ? [{ status: issuanceStatus }] : [],
  };
}

describe("unified booking history", () => {
  const timestamp = "2026-10-01T12:05:00.000Z";
  function operation(id: string, type: string, createdAt = timestamp, failureCode: string | null = null) {
    return { id, type, createdAt, timeLabel: createdAt, actorLabel: null, failureCode };
  }

  it("merges lifecycle and operations newest-first without losing retries or pending attempts", () => {
    render(<BookingHistory operations={[
      operation("start", "DELIVERY_STARTED"), operation("accepted", "DELIVERY_ACCEPTED"),
      operation("start-2", "DELIVERY_STARTED", "2026-10-01T12:07:00.000Z"),
      operation("failed", "DELIVERY_FAILED", "2026-10-01T12:08:00.000Z", "invalid_request"),
      operation("pending", "DELIVERY_STARTED", "2026-10-01T12:09:00.000Z"),
    ]} lifecycle={[{ id: "state", toState: "CONFIRMED", createdAt: "2026-10-01T12:06:00.000Z", timeLabel: "12:06", actorLabel: "Operator", reason: "Bank payment" }]} />);
    const history = within(screen.getByRole("region", { name: enMessages.Bookings.detail.history }));
    const items = history.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent(enMessages.Bookings.operations.events.DELIVERY_STARTED);
    expect(items[1]).toHaveTextContent(enMessages.Bookings.operations.events.DELIVERY_FAILED);
    expect(items[2]).toHaveTextContent("Bank payment");
    expect(items[3]).toHaveTextContent(enMessages.Bookings.operations.events.DELIVERY_ACCEPTED);
    expect(history.getByRole("img", { name: enMessages.Bookings.operations.events.DELIVERY_ACCEPTED })).toHaveClass("text-green-600");
  });

  it.each(Object.entries({ en: enMessages, es: esMessages, ca: caMessages }))("explains failures on hover and keyboard focus in %s", async (locale, messages) => {
    const user = userEvent.setup();
    render(<BookingHistory operations={[
      operation("started", "DELIVERY_STARTED"), operation("result", "DELIVERY_FAILED", timestamp, "invalid_request"),
    ]} lifecycle={[]} />, locale, messages);
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    const failure = screen.getByRole("button", { name: messages.Bookings.operations.events.DELIVERY_FAILED });
    expect(failure.querySelector("svg")).toHaveClass("text-red-600");
    await user.hover(failure);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(messages.Bookings.operations.reasons.invalid_request);
    await user.unhover(failure);
    await user.tab();
    expect(failure).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(messages.Bookings.operations.reasons.invalid_request);
  });

  it("preserves unknown outcomes and hides untrusted failure text", async () => {
    const user = userEvent.setup();
    render(<BookingHistory operations={[operation("unknown", "DELIVERY_UNKNOWN", timestamp, "private@example.test")]} lifecycle={[]} />);
    expect(screen.queryByRole("img", { name: enMessages.Bookings.operations.events.DELIVERY_ACCEPTED })).not.toBeInTheDocument();
    await user.hover(screen.getByRole("button", { name: enMessages.Bookings.operations.events.DELIVERY_UNKNOWN }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(enMessages.Bookings.operations.reasons.unexpected);
    expect(screen.getByRole("tooltip")).not.toHaveTextContent("private@example.test");
  });

  it.each(Object.entries({ en: enMessages, es: esMessages, ca: caMessages }))(
    "keeps five recent events visible and expands older history in %s",
    async (locale, messages) => {
      const user = userEvent.setup();
      const lifecycle = Array.from({ length: 6 }, (_, index) => {
        const createdAt = new Date(Date.UTC(2026, 9, 1, 12, index));
        return {
          id: `event-${index}`,
          toState: "CONFIRMED",
          reason: `reason-${index}`,
          createdAt: createdAt.toISOString(),
          timeLabel: createdAt.toISOString(),
          actorLabel: null,
        };
      });

      render(<BookingHistory operations={[]} lifecycle={lifecycle} />, locale, messages);

      const history = within(screen.getByRole("region", { name: messages.Bookings.detail.history }));
      const lists = history.getAllByRole("list");
      expect(within(lists[0]).getAllByRole("listitem")).toHaveLength(5);
      expect(history.getByText(/reason-5/u)).toBeVisible();
      expect(history.getByText(/reason-0/u)).not.toBeVisible();

      const expectedOlderLabel = ({
        en: "Show 1 older event",
        es: "Mostrar 1 evento anterior",
        ca: "Mostra 1 esdeveniment anterior",
      } as Record<string, string>)[locale];
      expect(expectedOlderLabel).toBeDefined();
      const olderSummary = history.getByText(expectedOlderLabel);
      expect(olderSummary.tagName).toBe("SUMMARY");
      await user.click(olderSummary);
      expect(within(lists[1]).getAllByRole("listitem")).toHaveLength(1);
      expect(history.getByText(/reason-0/u)).toBeVisible();
    },
  );
});

describe("booking detail estimate delivery warning", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireBookingActor.mockResolvedValue({ id: "operator-1" });
    mocks.inspectCustomerContact.mockResolvedValue({
      status: "no_key",
      differences: [],
      estimates: [],
    });
    mocks.listBookingPaymentCandidates.mockResolvedValue([]);
    mocks.getTranslations.mockResolvedValue((key: string) => translate(key));
  });

  it.each([
    ["ca", caMessages],
    ["es", esMessages],
    ["en", enMessages],
  ] as const)("shows the current state and customer before payments in %s", async (locale, messages) => {
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), state: "AWAITING_PAYMENT" });
    mocks.getTranslations.mockResolvedValue((key: string, values?: Record<string, string>) => translate(key, messages, values));

    render(await BookingDetailPage({ params: Promise.resolve({ locale, id: "booking-1" }) }), locale, messages);

    const { customer, lifecycle, payments, progress: progressLabels } = messages.Bookings.detail;
    const progressCard = screen.getByRole("region", { name: progressLabels.title });
    const customerCard = screen.getByRole("region", { name: customer });
    const paymentsCard = screen.getByRole("region", { name: payments });
    expect(progressCard.compareDocumentPosition(customerCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(customerCard.compareDocumentPosition(paymentsCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(progressCard).getByText(messages.Bookings.states.AWAITING_PAYMENT)).toBeVisible();
    expect(screen.getAllByText(messages.Bookings.states.AWAITING_PAYMENT)).toHaveLength(1);

    expect(within(progressCard).getByRole("list", { name: lifecycle.title })).toBeVisible();
    const states = messages.Bookings.states;
    const info = (state: keyof typeof states) =>
      within(progressCard).getByRole("button", { name: lifecycle.explain.replace("{state}", states[state]) });
    const row = (state: keyof typeof states) => info(state).parentElement!;
    expect(within(progressCard).getAllByRole("button")).toHaveLength(7);
    const current = row("AWAITING_PAYMENT");
    expect(current).toHaveAttribute("aria-current", "step");
    expect(current).toHaveTextContent(lifecycle.current);
    expect(row("IN_REVIEW")).toHaveTextContent(lifecycle.completed);
    expect(row("CONFIRMED")).not.toHaveTextContent(lifecycle.completed);
    expect(row("REJECTED")).not.toHaveAttribute("aria-current");
    expect(screen.queryByText(lifecycle.descriptions.REJECTED)).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.hover(info("REJECTED"));
    expect(await screen.findByText(lifecycle.descriptions.REJECTED)).toBeVisible();
    await user.unhover(info("REJECTED"));
    await waitFor(() => expect(screen.queryByText(lifecycle.descriptions.REJECTED)).not.toBeInTheDocument());
    await user.click(info("CONFIRMED"));
    expect(await screen.findByText(lifecycle.descriptions.CONFIRMED)).toBeVisible();

    const stepIn = (state: keyof typeof messages.Bookings.states, label: string) =>
      within(row(state).closest("li")!).getByText(label).closest("li");
    expect(stepIn("IN_REVIEW", progressLabels.quote)).toHaveTextContent(progressLabels.done);
    expect(stepIn("AWAITING_PAYMENT", progressLabels.payment)).toHaveTextContent(progressLabels.pending);
    expect(stepIn("AWAITING_PAYMENT", progressLabels.invoice)).toBeInTheDocument();
    expect(stepIn("CONFIRMED", progressLabels.calendar)).toBeInTheDocument();
    expect(stepIn("CONFIRMED", progressLabels.confirmationMail)).toBeInTheDocument();
  });

  it.each(["REJECTED", "CANCELLED"] as const)("shows %s without an active progress checklist", async (state) => {
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), state });

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    const progressCard = screen.getByRole("region", { name: enMessages.Bookings.detail.progress.title });
    expect(within(progressCard).getByText(enMessages.Bookings.states[state])).toBeVisible();
    expect(within(progressCard).getByText(enMessages.Bookings.states[state]).parentElement).toHaveAttribute("aria-current", "step");
    expect(within(progressCard).queryByText(enMessages.Bookings.detail.progress.payment)).not.toBeInTheDocument();
  });

  it("shows a stable non-PII warning for an unknown Holded outcome", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithDelivery("UNKNOWN"));

    render(
      await BookingDetailPage({
        params: Promise.resolve({ locale: "en", id: "booking-1" }),
      }),
    );

    const attention = within(screen.getByRole("region", { name: enMessages.Bookings.detail.attention }));
    expect(attention.getByRole("alert")).toHaveTextContent(
      enMessages.Bookings.detail.deliveryUnknown,
    );
    expect(attention.getByRole("alert")).not.toHaveTextContent("fiscal@example.test");
  });

  it("groups booking failures in one attention card and removes redundant page sections", async () => {
    const calendar = await import("@/modules/calendar/services/booking-sync");
    const mail = await import("@/modules/booking/services/mail");
    vi.mocked(calendar.getGoogleCalendarBookingSyncView).mockResolvedValueOnce({
      status: "failed",
      lastFailureCode: null,
      eventId: "event-1",
    });
    vi.mocked(mail.getBookingConfirmationMailStatus).mockResolvedValueOnce("failed");
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithReserveInvoice("UNKNOWN"),
      state: "CONFIRMED",
      bankPaymentOperation: { bookingRequestId: "booking-1", stage: "PAID", status: "UNKNOWN" },
    });

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    const attention = within(screen.getByRole("region", { name: enMessages.Bookings.detail.attention }));
    expect(attention.getByText(enMessages.Bookings.detail.reserveInvoiceUnknown)).toBeVisible();
    expect(attention.getByText(enMessages.Calendar.googleBookingSync.failed)).toBeVisible();
    expect(attention.getByText(enMessages.Bookings.confirmationMail.failed)).toBeVisible();
    expect(attention.getByText(enMessages.BankMovements.payment.statuses.UNKNOWN)).toBeVisible();
    expect(screen.queryAllByRole("region", { name: enMessages.Bookings.detail.attention })).toHaveLength(1);
    expect(screen.queryByRole("navigation", { name: enMessages.Bookings.detail.sectionNavigation.label })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: enMessages.Bookings.detail.nextAction.title })).not.toBeInTheDocument();
  });

  it("keeps the attention card hidden when all integrations are healthy", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithDelivery("ACCEPTED"));

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    expect(screen.queryByRole("region", { name: enMessages.Bookings.detail.attention })).not.toBeInTheDocument();
  });

  it.each(Object.entries({ en: enMessages, es: esMessages, ca: caMessages }))(
    "shows the restored booking as awaiting payment and keeps the expiry in its %s history",
    async (locale, messages) => {
      mocks.getTranslations.mockResolvedValue((key: string) => translate(key, messages));
      mocks.getBookingDetail.mockResolvedValue({
        ...bookingWithDelivery("ACCEPTED"), state: "AWAITING_PAYMENT",
        paymentDueAt: new Date("2026-12-10T00:00:00.000Z"),
        auditEvents: [
          { id: "restored", fromState: "EXPIRED", toState: "AWAITING_PAYMENT", createdAt: new Date("2026-12-16T00:00:00.000Z") },
          { id: "expired", fromState: "AWAITING_PAYMENT", toState: "EXPIRED", createdAt: new Date("2026-12-11T00:00:00.000Z") },
        ],
      });

      render(await BookingDetailPage({ params: Promise.resolve({ locale, id: "booking-1" }) }), locale, messages);

      expect(screen.getByText(messages.Bookings.states.AWAITING_PAYMENT)).toBeVisible();
      expect(screen.getByRole("list", { name: messages.Bookings.detail.lifecycle.title })).toBeVisible();
      expect(screen.getByRole("heading", { name: messages.Bookings.bankCandidates.title })).toBeVisible();
      const history = within(screen.getByRole("region", { name: messages.Bookings.detail.history }));
      expect(history.getByText(new RegExp(messages.Bookings.detail.expiryRetired))).toBeVisible();
      expect(history.getByText(new RegExp(messages.Bookings.states.EXPIRED))).toBeVisible();
    },
  );

  it("shows an unfinished bank operation instead of allowing a second payment selection", async () => {
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"), state: "AWAITING_PAYMENT",
      bankPaymentOperation: { bookingRequestId: "booking-1", stage: "PAID", status: "UNKNOWN" },
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    expect(screen.getByText(enMessages.BankMovements.payment.statuses.UNKNOWN)).toBeVisible();
    expect(screen.queryByRole("heading", { name: enMessages.Bookings.bankCandidates.title })).not.toBeInTheDocument();
    expect(mocks.listBookingPaymentCandidates).not.toHaveBeenCalled();
  });

  it("hides the manual calendar link once the app created the Google Calendar event", async () => {
    const { getBookingCalendar } = await import("@/modules/calendar/services/links");
    const { getGoogleCalendarBookingSyncView } = await import("@/modules/calendar/services/booking-sync");
    vi.mocked(getBookingCalendar).mockResolvedValueOnce({ status: "ok", link: null, candidates: [], history: [] });
    vi.mocked(getGoogleCalendarBookingSyncView).mockResolvedValueOnce({ status: "created", lastFailureCode: null, eventId: "event-1" });
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), state: "CONFIRMED" });

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    const progress = within(screen.getByRole("list", { name: enMessages.Bookings.detail.lifecycle.title }));
    expect(progress.getByText(enMessages.Bookings.detail.progress.calendar).closest("li")).toHaveTextContent(
      enMessages.Bookings.detail.progress.done,
    );
    expect(document.querySelector("#booking-calendar-heading")).toBeNull();
    expect(document.querySelector('a[href="#booking-calendar-heading"]')).toBeNull();
  });

  it("does not offer quote resend after a completed booking", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithDelivery("ACCEPTED"));

    render(
      await BookingDetailPage({
        params: Promise.resolve({ locale: "en", id: "booking-1" }),
      }),
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: enMessages.Bookings.actions.resendQuote })).not.toBeInTheDocument();
  });

  it("allows quote resend while payment is still pending after accepted delivery", async () => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "AWAITING_PAYMENT",
    });

    render(
      await BookingDetailPage({
        params: Promise.resolve({ locale: "en", id: "booking-1" }),
      }),
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    const dialog = await openAction(user, enMessages.Bookings.actions.resendQuote);
    expect(dialog.getByRole("button", { name: enMessages.Bookings.actions.resendQuote })).toBeEnabled();
  });

  it("disables resend for an unknown estimate delivery", async () => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("UNKNOWN"),
      state: "AWAITING_PAYMENT",
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    const dialog = await openAction(user, enMessages.Bookings.actions.resendQuote);
    expect(dialog.getByRole("button", { name: enMessages.Bookings.actions.resendQuote })).toBeDisabled();
  });

  it("offers approval without sending the quote email while the request is in review", async () => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "IN_REVIEW",
      documents: [],
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    expect(screen.getByRole("button", { name: enMessages.Bookings.actions.approve })).toBeEnabled();
    const dialog = await openAction(user, enMessages.Bookings.actions.approveWithoutEmail);
    expect(dialog.getByRole("button", { name: enMessages.Bookings.actions.approveWithoutEmail })).toBeEnabled();
  });

  it.each([["en", enMessages], ["es", esMessages], ["ca", caMessages]] as const)(
    "prefills the stay editor from the booking in %s",
    async (locale, messages) => {
      const user = userEvent.setup();
      mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), state: "IN_REVIEW", documents: [] });
      mocks.getTranslations.mockResolvedValue((key: string) => translate(key, messages));
      render(await BookingDetailPage({ params: Promise.resolve({ locale, id: "booking-1" }) }), locale, messages);
      const { title, startDate, endDate, headcount } = messages.Bookings.stayEditor;
      const editor = await openAction(user, title, messages);
      expect(editor.getByLabelText(startDate)).toHaveValue("2027-05-10");
      expect(editor.getByLabelText(endDate)).toHaveValue("2027-05-12");
      expect(editor.getByLabelText(headcount)).toHaveValue(30);
    },
  );

  it.each([
    ["CONFIRMED", { state: "CONFIRMED" }, true],
    ["AWAITING_PAYMENT with a recorded payment", {
      state: "AWAITING_PAYMENT",
      payments: [{ id: "payment-1", amountCents: 20_000, receivedAt: new Date("2027-04-01T00:00:00.000Z"), reference: null }],
    }, false],
  ] as const)("decides whether to offer a stay change for a %s booking", async (_case, overrides, offered) => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), ...overrides });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    await user.click(screen.getByRole("button", { name: enMessages.Bookings.detail.moreActions }));
    expect(await screen.findByRole("menu")).toBeVisible();
    const item = screen.queryByRole("menuitem", { name: enMessages.Bookings.stayEditor.title });
    if (offered) expect(item).toBeVisible();
    else expect(item).not.toBeInTheDocument();
  });

  it("explains that a confirmed booking keeps its collected advance and resends the estimate", async () => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), state: "CONFIRMED" });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    const editor = await openAction(user, enMessages.Bookings.stayEditor.title);
    const { notices } = enMessages.Bookings.stayEditor;
    expect(editor.getByText(notices.estimate)).toBeVisible();
    expect(editor.getByText(notices.resend)).toBeVisible();
    expect(editor.getByText(notices.advanceKept)).toBeVisible();
  });

  it("offers to retry a stay change that could not be synchronized", async () => {
    mocks.hasFailedStaySync.mockResolvedValueOnce(true);
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), state: "CONFIRMED" });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    expect(screen.getByText(enMessages.Bookings.detail.staySyncFailed)).toBeVisible();
    expect(screen.getByRole("button", { name: enMessages.Bookings.detail.retryStaySync })).toBeEnabled();
  });

  it("offers to change the customer while the request is in review without an estimate", async () => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "IN_REVIEW",
      documents: [],
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    const customer = await openAction(user, enMessages.Bookings.customerChange.title);
    expect(customer.getByLabelText(enMessages.Bookings.customerChange.taxId)).toBeInTheDocument();
  });

  it.each([
    ["CREATED", "en", enMessages],
    ["CREATED", "es", esMessages],
    ["CREATED", "ca", caMessages],
    ["DELETED", "en", enMessages],
    ["PENDING", "en", enMessages],
    [null, "en", enMessages],
  ] as const)(
    "shows the Google Calendar creation in history only for an event that was created (%s, %s)",
    async (status, locale, messages) => {
      mocks.getTranslations.mockResolvedValue((key: string) => translate(key, messages));
      mocks.getBookingDetail.mockResolvedValue({
        ...bookingWithDelivery("ACCEPTED"),
        state: status === "DELETED" ? "CANCELLED" : status === "PENDING" ? "AWAITING_PAYMENT" : "CONFIRMED",
        googleCalendarEvent: status ? { status } : null,
        auditEvents: status === "PENDING" ? [] : [{ id: "confirmation", fromState: "AWAITING_PAYMENT", toState: "CONFIRMED", reason: null,
          actor: null, createdAt: new Date("2026-10-01T10:00:00Z") }],
      });
      render(await BookingDetailPage({ params: Promise.resolve({ locale, id: "booking-1" }) }), locale, messages);
      const history = within(screen.getByRole("region", { name: messages.Bookings.detail.history }));
      const entry = history.queryByText(messages.Bookings.operations.events.GOOGLE_CALENDAR_EVENT_CREATED, { exact: false });
      if (status === "CREATED" || status === "DELETED") expect(entry).toBeVisible();
      else expect(entry).not.toBeInTheDocument();
    },
  );

  it("credits the calendar creation to the operator who confirmed the booking", async () => {
    mocks.getTranslations.mockResolvedValue((key: string) => translate(key, caMessages));
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "CONFIRMED",
      googleCalendarEvent: { status: "CREATED" },
      auditEvents: [{ id: "confirmation", fromState: "AWAITING_PAYMENT", toState: "CONFIRMED", reason: null,
        actor: { name: "Operator One", email: "operator@example.test" }, createdAt: new Date("2026-10-01T10:00:00Z") }],
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "ca", id: "booking-1" }) }), "ca", caMessages);
    const history = within(screen.getByRole("region", { name: caMessages.Bookings.detail.history }));
    const entry = history.getByText(caMessages.Bookings.operations.events.GOOGLE_CALENDAR_EVENT_CREATED, { exact: false })
      .closest("li");
    expect(entry).toHaveTextContent("Operator One");
    expect(entry).not.toHaveTextContent(caMessages.Bookings.detail.systemActor);
  });

  it.each([
    ["once the request has been approved", { state: "AWAITING_PAYMENT" }],
    ["once an estimate is linked", { state: "IN_REVIEW" }],
  ])("does not offer to change the customer %s", async (_case, overrides) => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({ ...bookingWithDelivery("ACCEPTED"), ...overrides });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    await user.click(screen.getByRole("button", { name: enMessages.Bookings.detail.moreActions }));
    expect(await screen.findByRole("menu")).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: enMessages.Bookings.customerChange.title })).not.toBeInTheDocument();
  });

  it("offers the first send of an estimate that was issued without email", async () => {
    const user = userEvent.setup();
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "AWAITING_PAYMENT",
      documents: [
        { id: "document-1", type: "ESTIMATE", holdedId: "estimate-1", documentNumber: "P-1", sentAt: null, delivery: null },
      ],
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    const dialog = await openAction(user, enMessages.Bookings.actions.sendQuote);
    expect(dialog.getByRole("button", { name: enMessages.Bookings.actions.sendQuote })).toBeEnabled();
    expect(screen.queryByRole("button", { name: enMessages.Bookings.actions.resendQuote })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: enMessages.Bookings.detail.closeActions }));
    expect(screen.getByRole("button", { name: enMessages.Bookings.actions.editAdvance })).toBeEnabled();
  });

  it("does not offer to edit the advance once the booking is past payment", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithDelivery("ACCEPTED"));
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    expect(screen.queryByRole("button", { name: enMessages.Bookings.actions.editAdvance })).not.toBeInTheDocument();
  });

  it("shows durable document events in the lifecycle history", async () => {
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      operationEvents: [
        { id: "event-1", type: "ESTIMATE_CREATED", createdAt: new Date("2026-10-01T09:00:00Z"), actor: null, failureCode: null },
        { id: "event-2", type: "DELIVERY_ACCEPTED", createdAt: new Date("2026-10-01T09:01:00Z"), actor: null, failureCode: null },
      ],
    });
    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));
    expect(screen.queryByRole("region", { name: "Logs" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: enMessages.Bookings.detail.history })).toHaveTextContent(enMessages.Bookings.operations.events.ESTIMATE_CREATED);
    expect(screen.getByRole("region", { name: enMessages.Bookings.detail.history })).toHaveTextContent(enMessages.Bookings.operations.events.DELIVERY_ACCEPTED);
    expect(screen.getByRole("heading", { name: enMessages.Bookings.detail.history })).toBeVisible();
  });

  it.each([
    ["PREPARED", "reserveInvoiceProcessing"],
    ["ISSUED", "reserveInvoiceSent"],
    ["BLOCKED", "reserveInvoiceBlocked"],
    ["UNKNOWN", "reserveInvoiceUnknown"],
  ] as const)(
    "shows the safe reserve invoice status for %s",
    async (issuanceStatus, messageKey) => {
      mocks.getBookingDetail.mockResolvedValue(
        bookingWithReserveInvoice(
          issuanceStatus,
          issuanceStatus === "ISSUED" ? "ACCEPTED" : undefined,
        ),
      );

      render(
        await BookingDetailPage({
          params: Promise.resolve({ locale: "en", id: "booking-1" }),
        }),
      );

      expect(screen.getByText(enMessages.Bookings.detail[messageKey])).toBeVisible();
    },
  );

  it("shows an unknown invoice delivery without claiming it was sent", async () => {
    mocks.getBookingDetail.mockResolvedValue(
      bookingWithReserveInvoice("ISSUED", "UNKNOWN"),
    );

    render(
      await BookingDetailPage({
        params: Promise.resolve({ locale: "en", id: "booking-1" }),
      }),
    );

    expect(
      screen.getByText(enMessages.Bookings.detail.reserveInvoiceDeliveryUnknown),
    ).toBeVisible();
    expect(
      screen.queryByText(enMessages.Bookings.detail.reserveInvoiceSent),
    ).not.toBeInTheDocument();
  });

  it.each([
    ["an accepted delivery", "ACCEPTED"],
    ["a legacy send timestamp", undefined],
  ] as const)("marks a reserve invoice with %s as sent without an issuance record", async (_, deliveryStatus) => {
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithReserveInvoice(null, deliveryStatus, new Date("2026-10-01T12:05:00Z")),
      state: "CONFIRMED",
      bankPaymentOperation: { bookingRequestId: "booking-1", stage: "COMPLETED", status: "COMPLETED" },
    });

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    const { documents, progress, reserveInvoiceSent } = enMessages.Bookings.detail;
    const progressList = within(screen.getByRole("list", { name: enMessages.Bookings.detail.lifecycle.title }));
    expect(progressList.getByText(progress.invoice).closest("li")).toHaveTextContent(progress.done);
    expect(within(screen.getByRole("region", { name: documents })).getByText(reserveInvoiceSent)).toBeVisible();
  });

  it("flags uncertain bank invoice delivery even without a separate issuance record", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithReserveInvoice(null, "UNKNOWN"));

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    const { attention, progress, reserveInvoiceDeliveryUnknown } = enMessages.Bookings.detail;
    const progressList = within(screen.getByRole("list", { name: enMessages.Bookings.detail.lifecycle.title }));
    expect(progressList.getByText(progress.invoice).closest("li")).toHaveTextContent(progress.needsAttention);
    expect(within(screen.getByRole("region", { name: attention })).getByText(reserveInvoiceDeliveryUnknown)).toBeVisible();
  });

  it("keeps an issued invoice pending until there is evidence of sending", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithReserveInvoice("ISSUED"));

    render(await BookingDetailPage({ params: Promise.resolve({ locale: "en", id: "booking-1" }) }));

    const { progress, reserveInvoiceProcessing } = enMessages.Bookings.detail;
    const progressList = within(screen.getByRole("list", { name: enMessages.Bookings.detail.lifecycle.title }));
    expect(progressList.getByText(progress.invoice).closest("li")).toHaveTextContent(progress.pending);
    expect(screen.getByText(reserveInvoiceProcessing)).toBeVisible();
  });

  it("shows the exact amount expected to confirm the booking", async () => {
    mocks.getBookingDetail.mockResolvedValue(bookingWithDelivery("ACCEPTED"));

    render(
      await BookingDetailPage({
        params: Promise.resolve({ locale: "en", id: "booking-1" }),
      }),
    );

    const money = new Intl.NumberFormat("en", {
      style: "currency",
      currency: "EUR",
    });
    expect(screen.getByText(money.format(200))).toBeVisible();
    expect(screen.getByText(money.format(100))).toBeVisible();
    expect(screen.getByText(money.format(300))).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Refresh linked estimate" }),
    ).not.toBeInTheDocument();
  });

  it("offers to repair a linked estimate whose payment amounts are missing", async () => {
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "AWAITING_PAYMENT",
      advanceCents: null,
      depositCents: null,
      documents: [
        {
          id: "document-1",
          type: "ESTIMATE",
          holdedId: "6aa65f996fc9e17ce706fe70",
          documentNumber: null,
          totalCents: null,
          delivery: null,
        },
      ],
    });

    const page = await BookingDetailPage({
      params: Promise.resolve({ locale: "en", id: "booking-1" }),
    });
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        {page}
      </NextIntlClientProvider>,
    );

    expect(
      screen.getByText(
        "The linked estimate is missing information needed to match payments.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Refresh linked estimate" }),
    ).toBeEnabled();
  });

  it("shows matching bank income while a booking awaits payment", async () => {
    const money = new Intl.NumberFormat("en", {
      style: "currency",
      currency: "EUR",
    });
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "AWAITING_PAYMENT",
    });
    mocks.listBookingPaymentCandidates.mockResolvedValue([
      {
        movementId: "movement-1",
        bookingDate: "2026-09-11",
        narrative: "Synthetic payment without estimate reference",
        amountMinor: "31500",
        expectedAmountMinor: "30000",
        differenceMinor: "1500",
        currency: "EUR",
        estimateReferenceFound: false,
      },
    ]);

    const page = await BookingDetailPage({
      params: Promise.resolve({ locale: "en", id: "booking-1" }),
    });
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        {page}
      </NextIntlClientProvider>,
    );

    expect(
      screen.getByRole("heading", { name: "Matching bank income" }),
    ).toBeVisible();
    expect(
      screen.getByText("Synthetic payment without estimate reference"),
    ).toBeVisible();
    expect(screen.getByText(money.format(315))).toBeVisible();
    expect(screen.getAllByText(money.format(300))).toHaveLength(2);
    expect(screen.getByText(money.format(15))).toBeVisible();
    expect(screen.getByText("No estimate reference found")).toBeVisible();
    expect(screen.getByRole("button", { name: "Link payment" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeEnabled();
  });

  it("labels an unnumbered estimate without exposing its Holded id", async () => {
    const user = userEvent.setup();
    const holdedId = "6aa65f996fc9e17ce706fe70";
    mocks.getBookingDetail.mockResolvedValue({
      ...bookingWithDelivery("ACCEPTED"),
      state: "IN_REVIEW",
      documents: [],
    });
    mocks.inspectCustomerContact.mockResolvedValue({
      status: "matches",
      contactId: "contact-1",
      differences: [],
      estimates: [
        {
          id: holdedId,
          number: null,
          description: "10/05/27 - 12/05/27 - 30 persones PC",
          date: "2027-05-01",
          totalCents: 170_001,
          status: "draft",
          contactId: "contact-1",
          contactName: "Example organisation",
        },
      ],
    });

    const page = await BookingDetailPage({
      params: Promise.resolve({ locale: "en", id: "booking-1" }),
    });
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        {page}
      </NextIntlClientProvider>,
    );

    const estimates = await openAction(user, enMessages.Bookings.holdedEstimates.title);
    expect(estimates.getByText("Estimate without number")).toBeVisible();
    expect(screen.queryByText(holdedId)).not.toBeInTheDocument();
  });
});