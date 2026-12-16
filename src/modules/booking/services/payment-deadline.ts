import "server-only";

const PAYMENT_WINDOW_DAYS = 3;

export function paymentDeadlineFrom(approvedAt: Date): Date {
  const deadline = new Date(approvedAt);
  deadline.setUTCDate(deadline.getUTCDate() + PAYMENT_WINDOW_DAYS);
  return deadline;
}
