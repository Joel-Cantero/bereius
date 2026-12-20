import "server-only";

import { z } from "zod";
import { createTranslator } from "next-intl";

import type { BoardType } from "@/generated/prisma/enums";
import { createSmtpSender, type SmtpSender } from "@/lib/mail/smtp";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import caMessages from "@/messages/ca.json";
import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";
import {
  enqueueJob,
  reopenJob,
  runJobNow,
  type OutboxJob,
} from "@/modules/booking/services/outbox";
import { paymentReminderBody } from "@/modules/booking/payment-reminder";
import { resolveIntegration } from "@/modules/booking/services/settings";

export const BOOKING_MAIL_JOB_KIND = "booking.mail";

const messagePayloadSchema = z.object({
  to: z.email(),
  subject: z.string().min(1),
  text: z.string().min(1),
  html: z.string().min(1).optional(),
  replyTo: z.email().optional(),
});

export type BookingMailPayload = z.infer<typeof messagePayloadSchema>;

/** Booking notifications are written in Catalan, the language of the house. */
export const BOOKING_MAIL_LOCALE = "ca";

const CATALOGS = { ca: caMessages, es: esMessages, en: enMessages } as const;

export interface BookingConfirmationDetails {
  customerName: string;
  startDate: Date;
  endDate: Date;
  headcount: number;
  boardType: BoardType;
  amountCents: number;
}

export function bookingConfirmedMail(
  booking: BookingConfirmationDetails,
  options: { locale?: keyof typeof CATALOGS; test?: boolean } = {},
): Omit<BookingMailPayload, "to"> {
  const locale = options.locale ?? BOOKING_MAIL_LOCALE;
  const t = createTranslator({
    locale,
    messages: CATALOGS[locale],
    namespace: "BookingMail.confirmed",
  });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
  const amount = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(
    booking.amountCents / 100,
  );
  const supportEmail = getEnv().BRAND.supportEmail?.trim() || undefined;
  const lines = [
    ...(options.test ? [t("testNotice"), ""] : []),
    t("greeting", { name: booking.customerName }),
    "",
    t("intro", { amount }),
    "",
    t("details"),
    `- ${t("arrival", { date: date.format(booking.startDate) })}`,
    `- ${t("departure", { date: date.format(booking.endDate) })}`,
    `- ${t("headcount", { count: String(booking.headcount) })}`,
    `- ${t("board", { board: t(booking.boardType === "SELF_CATERING" ? "selfCatering" : "fullBoard") })}`,
    "",
    t("invoice"),
    ...(supportEmail ? [t("questions", { email: supportEmail })] : []),
    "",
    t("closing"),
  ];
  return {
    subject: t("subject", {
      start: date.format(booking.startDate),
      end: date.format(booking.endDate),
    }),
    text: lines.join("\n"),
    ...(supportEmail ? { replyTo: supportEmail } : {}),
  };
}

export interface BookingClosureDetails {
  customerName: string;
  startDate: Date;
  endDate: Date;
  headcount: number;
  boardType: BoardType;
  /** Holded estimate number, when one was issued. */
  estimateNumber?: string | null;
  reason?: string | null;
}

/** Tells the customer a request was declined or a booking cancelled, with the stay for context. */
export function bookingClosedMail(
  kind: "cancelled" | "rejected",
  booking: BookingClosureDetails,
  options: { locale?: keyof typeof CATALOGS } = {},
): Omit<BookingMailPayload, "to"> {
  const locale = options.locale ?? BOOKING_MAIL_LOCALE;
  const t = createTranslator({
    locale,
    messages: CATALOGS[locale],
    namespace: `BookingMail.${kind}`,
  });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
  const supportEmail = getEnv().BRAND.supportEmail?.trim() || undefined;
  const estimateNumber = booking.estimateNumber?.trim();
  const reason = booking.reason?.trim();
  const lines = [
    t("greeting", { name: booking.customerName }),
    "",
    t("intro"),
    ...(reason ? ["", t("reason", { reason })] : []),
    "",
    t("details"),
    ...(estimateNumber ? [`- ${t("estimate", { number: estimateNumber })}`] : []),
    `- ${t("arrival", { date: date.format(booking.startDate) })}`,
    `- ${t("departure", { date: date.format(booking.endDate) })}`,
    `- ${t("headcount", { count: String(booking.headcount) })}`,
    `- ${t("board", { board: t(booking.boardType === "SELF_CATERING" ? "selfCatering" : "fullBoard") })}`,
    "",
    ...(supportEmail ? [t("questions", { email: supportEmail }), ""] : []),
    t("closing"),
  ];
  return {
    subject: t("subject", {
      start: date.format(booking.startDate),
      end: date.format(booking.endDate),
    }),
    text: lines.join("\n"),
    ...(supportEmail ? { replyTo: supportEmail } : {}),
  };
}

export interface PaymentReminderDetails {
  customerName: string;
  startDate: Date;
  endDate: Date;
  headcount: number;
  boardType: BoardType;
  amountCents: number;
  estimateNumber?: string | null;
}

/** Reminds a customer that the dates stay unreserved until the advance arrives. */
export function paymentReminderMail(
  booking: PaymentReminderDetails,
  options: { locale?: keyof typeof CATALOGS } = {},
): Omit<BookingMailPayload, "to"> {
  const locale = options.locale ?? BOOKING_MAIL_LOCALE;
  const t = createTranslator({
    locale,
    messages: CATALOGS[locale],
    namespace: "BookingMail.paymentReminder",
  });
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
  const amount = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(
    booking.amountCents / 100,
  );
  const supportEmail = getEnv().BRAND.supportEmail?.trim() || undefined;
  const estimateNumber = booking.estimateNumber?.trim();
  const start = date.format(booking.startDate);
  const end = date.format(booking.endDate);
  return {
    subject: t("subject", { start, end }),
    text: paymentReminderBody({
      greeting: t("greeting", { name: booking.customerName }),
      intro: estimateNumber
        ? t("intro", { amount, number: estimateNumber })
        : t("introWithoutEstimate", { amount }),
      urgency: t("urgency"),
      details: t("details"),
      stay: [
        t("arrival", { date: start }),
        t("departure", { date: end }),
        t("headcount", { count: String(booking.headcount) }),
        t("board", {
          board: t(booking.boardType === "SELF_CATERING" ? "selfCatering" : "fullBoard"),
        }),
      ],
      reference: estimateNumber ? t("reference", { number: estimateNumber }) : null,
      alreadyPaid: t("alreadyPaid"),
      questions: supportEmail ? t("questions", { email: supportEmail }) : null,
      closing: t("closing"),
    }),
    ...(supportEmail ? { replyTo: supportEmail } : {}),
  };
}

/**
 * Records a booking notification and sends it in the same request.
 *
 * The key makes a repeated call for the same reason a no-op. A delivery failure
 * is recorded on the job and logged, but never undoes the booking decision.
 */
export async function sendBookingMail(
  idempotencyKey: string,
  payload: BookingMailPayload,
): Promise<boolean> {
  const key = `${BOOKING_MAIL_JOB_KIND}:${idempotencyKey}`;
  await enqueueJob({
    kind: BOOKING_MAIL_JOB_KIND,
    idempotencyKey: key,
    payload: messagePayloadSchema.parse(payload),
  });
  return sendRecordedBookingMail(key);
}

/** Sends an already recorded notification; returns false if it was not sent. */
export async function sendRecordedBookingMail(key: string): Promise<boolean> {
  try {
    return await runJobNow(key, (job) => runBookingMailJob(job));
  } catch {
    logger.warn({ event: "booking_mail_failed" }, "booking notification was not sent");
    return false;
  }
}

export async function resolveBookingMailSender(): Promise<SmtpSender> {
  const { config, secret } = await resolveIntegration("BOOKING_MAIL");

  return createSmtpSender(
    {
      host: config.host,
      port: config.port,
      secure: config.secure,
      username: config.username,
      password: secret,
      fromEmail: config.fromEmail,
    },
    getEnv().PROJECT_NAME.trim(),
  );
}

export async function runBookingMailJob(
  job: OutboxJob,
  overrides: { sender?: SmtpSender } = {},
): Promise<void> {
  const message = messagePayloadSchema.parse(job.payload);
  const sender = overrides.sender ?? (await resolveBookingMailSender());

  await sender.send(message);
}

export function bookingConfirmedMailKey(bookingRequestId: string): string {
  return `${BOOKING_MAIL_JOB_KIND}:confirmed:${bookingRequestId}`;
}

export type BookingConfirmationMailStatus = "none" | "sent" | "failed";

/** Whether a confirmed booking's confirmation email went out. */
export async function getBookingConfirmationMailStatus(
  bookingRequestId: string,
): Promise<BookingConfirmationMailStatus> {
  const job = await db.integrationJob.findUnique({
    where: { idempotencyKey: bookingConfirmedMailKey(bookingRequestId) },
    select: { status: true },
  });
  if (!job) return "none";
  return job.status === "SUCCEEDED" ? "sent" : "failed";
}

export class ConfirmationMailResendError extends Error {
  constructor(readonly code: "state_changed") {
    super(code);
    this.name = "ConfirmationMailResendError";
  }
}

/**
 * Sends a confirmed booking's unsent confirmation again, rebuilt from the
 * booking's current data so it uses today's wording. Returns whether it was sent.
 */
export async function resendBookingConfirmationMail(bookingRequestId: string): Promise<boolean> {
  const key = bookingConfirmedMailKey(bookingRequestId);
  const [booking, job] = await Promise.all([
    db.bookingRequest.findUnique({
      where: { id: bookingRequestId },
      include: {
        payments: { orderBy: { createdAt: "asc" }, take: 1, select: { amountCents: true } },
        customer: { select: { email: true, name: true } },
      },
    }),
    db.integrationJob.findUnique({
      where: { idempotencyKey: key },
      select: { id: true, status: true },
    }),
  ]);
  if (
    !booking ||
    booking.state !== "CONFIRMED" ||
    booking.payments.length === 0 ||
    !job ||
    job.status === "SUCCEEDED"
  ) {
    throw new ConfirmationMailResendError("state_changed");
  }

  const payload = messagePayloadSchema.parse({
    to: booking.customer.email,
    ...bookingConfirmedMail({
      customerName: booking.customer.name,
      startDate: booking.startDate,
      endDate: booking.endDate,
      headcount: booking.headcount,
      boardType: booking.boardType,
      amountCents: booking.payments[0].amountCents,
    }),
  });
  await db.integrationJob.updateMany({
    where: { id: job.id, status: { in: ["DEAD", "PENDING"] } },
    data: { payload },
  });
  await reopenJob(key);
  return sendRecordedBookingMail(key);
}
