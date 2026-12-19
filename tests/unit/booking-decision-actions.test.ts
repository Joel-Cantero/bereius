// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ requireBookingActor: vi.fn(), approveBooking: vi.fn(), cancelBooking: vi.fn(), updateAdvance: vi.fn(), updateBookingStay: vi.fn(), processStayChangeNow: vi.fn(), retryStayChangeSync: vi.fn(), revalidatePath: vi.fn(), warn: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.warn } }));
vi.mock("@/modules/booking/authorization", () => ({
  requireBookingActor: mocks.requireBookingActor,
  AuthorizationError: class extends Error {
    constructor(readonly code: "unauthenticated" | "forbidden") { super(code); }
  },
}));
vi.mock("@/modules/booking/services/decisions", () => ({
  approveBooking: mocks.approveBooking,
  cancelBooking: mocks.cancelBooking,
  recordPayment: vi.fn(),
  rejectBooking: vi.fn(),
  updateAdvance: mocks.updateAdvance,
  PaymentError: class extends Error {},
}));
vi.mock("@/modules/booking/services/stay-change", () => ({
  updateBookingStay: mocks.updateBookingStay,
  processStayChangeNow: mocks.processStayChangeNow,
  retryStayChangeSync: mocks.retryStayChangeSync,
  StayChangeError: class extends Error {
    constructor(readonly code: "busy" | "overlap", readonly overlaps: unknown[] = []) { super(code); }
  },
}));
vi.mock("@/modules/booking/services/lifecycle", () => ({
  BookingTransitionError: class extends Error {
    constructor(readonly code: "state_changed" | "reason_required") { super(code); }
  },
}));
vi.mock("@/modules/booking/services/quoting", () => ({
  processQuoteNow: vi.fn(),
  QuoteProcessingError: class extends Error {},
  QuoteResendError: class extends Error {},
}));

import { AuthorizationError } from "@/modules/booking/authorization";
import { BookingTransitionError } from "@/modules/booking/services/lifecycle";
import { GoogleCalendarError } from "@/modules/calendar/services/google-calendar";
import { processQuoteNow, QuoteProcessingError } from "@/modules/booking/services/quoting";
import { StayChangeError } from "@/modules/booking/services/stay-change";
import {
  approveBookingAction,
  approveBookingWithoutEmailAction,
  cancelBookingAction,
  retryStaySyncAction,
  updateAdvanceAction,
  updateBookingStayAction,
} from "@/modules/booking/actions/decisions";

function form(bookingRequestId = "booking-1") {
  const data = new FormData();
  data.set("bookingRequestId", bookingRequestId);
  data.set("expectedFrom", "IN_REVIEW");
  data.set("actorUserId", "forged-user");
  data.set("sendQuote", "true");
  return data;
}

describe("edit stay action", () => {
  const updatedAt = "2026-12-18T12:00:00.000Z";
  function stayForm(overrides: Record<string, string> = {}) {
    const data = new FormData();
    for (const [key, value] of Object.entries({
      startDate: "2027-03-27", endDate: "2027-03-30", headcount: "25",
      actorUserId: "forged-user", ...overrides,
    })) data.set(key, value);
    return data;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireBookingActor.mockResolvedValue({ userId: "operator-1", role: "OPERATOR" });
    mocks.updateBookingStay.mockResolvedValue({ changed: true, jobKeys: ["stay-job"] });
    mocks.processStayChangeNow.mockResolvedValue("synced");
  });

  it("saves UTC calendar dates as the trusted operator and synchronizes the change", async () => {
    await expect(updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm())).resolves.toEqual({ status: "done" });
    expect(mocks.updateBookingStay).toHaveBeenCalledExactlyOnceWith({
      bookingRequestId: "booking-1",
      actorUserId: "operator-1",
      expectedUpdatedAt: new Date(updatedAt),
      startDate: new Date("2027-03-27T00:00:00.000Z"),
      endDate: new Date("2027-03-30T00:00:00.000Z"),
      headcount: 25,
      acknowledgeOverlap: false,
    });
    expect(mocks.processStayChangeNow).toHaveBeenCalledExactlyOnceWith("booking-1", ["stay-job"]);
    expect(mocks.approveBooking).not.toHaveBeenCalled();
    expect(processQuoteNow).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings/[id]", "page");
  });

  it.each([
    ["startDate", "2027-02-29"],
    ["endDate", "2027-03-27"],
    ["headcount", "25.5"],
    ["headcount", "0"],
  ] as const)("rejects an invalid %s (%s) before persistence", async (field, value) => {
    await expect(updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm({ [field]: value })))
      .resolves.toEqual({ status: "invalid_stay", fields: [field] });
    expect(mocks.updateBookingStay).not.toHaveBeenCalled();
  });

  it("returns overlapping bookings and saves once the operator acknowledges them", async () => {
    mocks.updateBookingStay.mockRejectedValueOnce(new StayChangeError("overlap", [{
      id: "other", customerName: "Other group",
      startDate: new Date("2027-03-28T00:00:00.000Z"), endDate: new Date("2027-03-31T00:00:00.000Z"),
    }]));
    await expect(updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm())).resolves.toEqual({
      status: "overlap",
      overlaps: [{ customerName: "Other group", startDate: "2027-03-28", endDate: "2027-03-31" }],
    });
    expect(mocks.processStayChangeNow).not.toHaveBeenCalled();

    await updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm({ acknowledgeOverlap: "true" }));
    expect(mocks.updateBookingStay).toHaveBeenLastCalledWith(expect.objectContaining({ acknowledgeOverlap: true }));
  });

  it("keeps the saved stay but warns when synchronization fails", async () => {
    mocks.processStayChangeNow.mockResolvedValueOnce("estimate_failed");
    await expect(updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm()))
      .resolves.toEqual({ status: "saved_with_warning", warning: "estimate_failed" });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings/[id]", "page");
  });

  it("reports a booking busy with another operation", async () => {
    mocks.updateBookingStay.mockRejectedValueOnce(new StayChangeError("busy"));
    await expect(updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm()))
      .resolves.toEqual({ status: "error", reason: "stay_busy" });
  });

  it.each([
    ["synced", { status: "done" }],
    ["calendar_failed", { status: "error", reason: "stay_calendar_failed" }],
    [null, { status: "error", reason: "state_changed" }],
  ] as const)("retries failed stay synchronization (%s)", async (result, state) => {
    mocks.retryStayChangeSync.mockResolvedValueOnce(result);
    const data = new FormData();
    data.set("bookingRequestId", "booking-1");
    await expect(retryStaySyncAction({ status: "idle" }, data)).resolves.toEqual(state);
    expect(mocks.retryStayChangeSync).toHaveBeenCalledExactlyOnceWith("booking-1");
  });

  it.each(["unauthenticated", "forbidden"] as const)("refuses %s callers", async (reason) => {
    mocks.requireBookingActor.mockRejectedValueOnce(new AuthorizationError(reason));
    await expect(updateBookingStayAction("booking-1", updatedAt, { status: "idle" }, stayForm()))
      .resolves.toEqual({ status: "error", reason });
    expect(mocks.updateBookingStay).not.toHaveBeenCalled();
  });
});

describe("booking approval actions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireBookingActor.mockResolvedValue({ userId: "operator-1", role: "OPERATOR" });
    mocks.approveBooking.mockResolvedValue({ id: "claimed-job" });
  });

  it.each([
    { action: approveBookingAction, sendQuote: true },
    { action: approveBookingWithoutEmailAction, sendQuote: false },
  ])("approves as the trusted actor with sendQuote $sendQuote", async ({ action, sendQuote }) => {
    expect(await action({ status: "idle" }, form())).toEqual({ status: "done" });
    expect(mocks.approveBooking).toHaveBeenCalledWith({
      bookingRequestId: "booking-1",
      expectedFrom: "IN_REVIEW",
      actorUserId: "operator-1",
      sendQuote,
    });
    expect(processQuoteNow).toHaveBeenCalledExactlyOnceWith("booking-1", { id: "claimed-job" });
    expect(mocks.approveBooking).toHaveBeenCalledBefore(vi.mocked(processQuoteNow));
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings", "page");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings/[id]", "page");
  });

  it("reports a provider failure and refreshes the already-approved booking", async () => {
    vi.mocked(processQuoteNow).mockRejectedValueOnce(new QuoteProcessingError());
    expect(await approveBookingAction({ status: "idle" }, form())).toEqual({
      status: "error", reason: "quote_processing_failed",
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings/[id]", "page");
  });

  it.each(["unauthenticated", "forbidden"] as const)("refuses %s callers", async (reason) => {
    mocks.requireBookingActor.mockRejectedValue(new AuthorizationError(reason));
    expect(await approveBookingWithoutEmailAction({ status: "idle" }, form())).toEqual({ status: "error", reason });
    expect(mocks.approveBooking).not.toHaveBeenCalled();
  });

  it("rejects a missing booking identifier", async () => {
    expect(await approveBookingWithoutEmailAction({ status: "idle" }, form(""))).toEqual({ status: "error", reason: "invalid" });
    expect(mocks.approveBooking).not.toHaveBeenCalled();
  });

  it("reports a decision taken from a stale screen", async () => {
    mocks.approveBooking.mockRejectedValue(new BookingTransitionError("state_changed", "stale screen"));
    expect(await approveBookingWithoutEmailAction({ status: "idle" }, form())).toEqual({ status: "error", reason: "state_changed" });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("advance update action", () => {
  function advanceForm(advance: string | null) {
    const data = new FormData();
    data.set("bookingRequestId", "booking-1");
    if (advance !== null) data.set("advance", advance);
    data.set("actorUserId", "forged-user");
    return data;
  }

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireBookingActor.mockResolvedValue({ userId: "operator-1", role: "OPERATOR" });
  });

  it("stores the euros entered as cents for the trusted actor", async () => {
    expect(await updateAdvanceAction({ status: "idle" }, advanceForm("250.10"))).toEqual({ status: "done" });
    expect(mocks.updateAdvance).toHaveBeenCalledWith({
      bookingRequestId: "booking-1",
      actorUserId: "operator-1",
      advanceCents: 25_010,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings", "page");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/[locale]/(console)/bookings/[id]", "page");
  });

  it.each([null, "", " ", "-1", "abc", "1000001"])("rejects the advance %j", async (advance) => {
    expect(await updateAdvanceAction({ status: "idle" }, advanceForm(advance))).toEqual({ status: "error", reason: "invalid" });
    expect(mocks.updateAdvance).not.toHaveBeenCalled();
  });

  it("refuses unauthenticated callers", async () => {
    mocks.requireBookingActor.mockRejectedValue(new AuthorizationError("unauthenticated"));
    expect(await updateAdvanceAction({ status: "idle" }, advanceForm("100"))).toEqual({ status: "error", reason: "unauthenticated" });
    expect(mocks.updateAdvance).not.toHaveBeenCalled();
  });

  it("reports a booking that is no longer awaiting payment", async () => {
    mocks.updateAdvance.mockRejectedValue(new BookingTransitionError("state_changed", "paid"));
    expect(await updateAdvanceAction({ status: "idle" }, advanceForm("100"))).toEqual({ status: "error", reason: "state_changed" });
  });
});

describe("booking cancellation action", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireBookingActor.mockResolvedValue({ userId: "operator-1", role: "OPERATOR" });
  });

  it("returns a safe error when Google cannot delete the event", async () => {
    mocks.cancelBooking.mockRejectedValue(new GoogleCalendarError("unavailable"));

    expect(await cancelBookingAction({ status: "idle" }, form())).toEqual({
      status: "error",
      reason: "calendar_sync",
    });
    expect(mocks.warn).not.toHaveBeenCalled();
  });
});
