"use client";

import { useActionState, useEffect } from "react";
import { LoaderCircle, Send } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import type { PaymentReminderActionState } from "@/modules/booking/actions/payment-reminder";
import { useActionDialog } from "@/modules/booking/components/booking-more-actions";

type PaymentReminderAction = (
  previous: PaymentReminderActionState,
  formData: FormData,
) => Promise<PaymentReminderActionState>;

export function PaymentReminderForm({
  action,
  bookingRequestId,
  to,
  subject,
  text,
  lastSentAt,
  nextAllowedAt,
}: {
  action: PaymentReminderAction;
  bookingRequestId: string;
  to: string;
  subject: string;
  text: string;
  lastSentAt: Date | null;
  nextAllowedAt: Date | null;
}) {
  const t = useTranslations("Bookings.paymentReminder");
  const locale = useLocale();
  const dialog = useActionDialog();
  const [state, formAction, pending] = useActionState<PaymentReminderActionState, FormData>(
    async (previous, formData) => {
      const result = await action(previous, formData);
      if (result.status === "done") dialog?.close(t("sent"));
      return result;
    },
    { status: "idle" },
  );
  const setBusy = dialog?.setBusy;
  const dateTime = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Madrid",
  });

  useEffect(() => {
    setBusy?.(pending);
  }, [pending, setBusy]);

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="bookingRequestId" value={bookingRequestId} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{t("to")}</dt>
        <dd className="min-w-0 break-all">{to}</dd>
        <dt className="text-muted-foreground">{t("subject")}</dt>
        <dd className="min-w-0">{subject}</dd>
      </dl>
      <pre className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 font-sans text-sm whitespace-pre-wrap">
        {text}
      </pre>
      {lastSentAt ? (
        <p className="text-sm text-muted-foreground">
          {t("lastSent", { date: dateTime.format(lastSentAt) })}
        </p>
      ) : null}
      {nextAllowedAt ? (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-400">
          {t("tooSoon", { date: dateTime.format(nextAllowedAt) })}
        </p>
      ) : null}
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {t(`errors.${state.reason}`)}
        </p>
      ) : null}
      <Button type="submit" className="self-start" disabled={pending || nextAllowedAt !== null}>
        {pending ? (
          <LoaderCircle className="animate-spin" aria-hidden="true" />
        ) : (
          <Send aria-hidden="true" />
        )}
        {t("send")}
      </Button>
    </form>
  );
}
