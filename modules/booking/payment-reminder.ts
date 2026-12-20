/** A customer receives at most one advance payment reminder per day. */
export const PAYMENT_REMINDER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/** When the next reminder may go out, or null if one may be sent now. */
export function nextPaymentReminderAt(lastSentAt: Date | null, now: Date): Date | null {
  if (!lastSentAt) return null;
  const next = new Date(lastSentAt.getTime() + PAYMENT_REMINDER_COOLDOWN_MS);
  return next > now ? next : null;
}

export interface PaymentReminderText {
  greeting: string;
  intro: string;
  urgency: string;
  details: string;
  stay: string[];
  reference: string | null;
  alreadyPaid: string;
  questions: string | null;
  closing: string;
}

export function paymentReminderBody(text: PaymentReminderText): string {
  return [
    text.greeting,
    "",
    text.intro,
    text.urgency,
    "",
    text.details,
    ...text.stay.map((line) => `- ${line}`),
    "",
    ...(text.reference ? [text.reference] : []),
    text.alreadyPaid,
    ...(text.questions ? ["", text.questions] : []),
    "",
    text.closing,
  ].join("\n");
}
