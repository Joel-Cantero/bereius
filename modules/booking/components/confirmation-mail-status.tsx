"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Send } from "lucide-react";

import { ProgressDialog } from "@/components/progress-dialog";
import { Button } from "@/components/ui/button";
import type { ConfirmationMailActionState } from "@/modules/booking/actions/confirmation-mail";

const idle: ConfirmationMailActionState = { status: "idle" };

export function ConfirmationMailStatus({
  bookingRequestId,
  action,
}: {
  bookingRequestId: string;
  action: (
    previous: ConfirmationMailActionState,
    data: FormData,
  ) => Promise<ConfirmationMailActionState>;
}) {
  const t = useTranslations("Bookings.confirmationMail");
  const [state, formAction, pending] = useActionState(action, idle);

  if (state.status === "done") {
    return (
      <p role="status" className="text-sm text-green-700 dark:text-green-400">
        {t("sent")}
      </p>
    );
  }
  return (
    <section
      className="flex flex-col items-start gap-2"
      aria-labelledby={`confirmation-mail-${bookingRequestId}`}
    >
      <h2 id={`confirmation-mail-${bookingRequestId}`} className="text-sm font-medium">
        {t("title")}
      </h2>
      <p role="alert" className="text-sm text-red-700 dark:text-red-400">
        {t("failed")}
      </p>
      <form action={formAction} className="flex flex-col items-start gap-2">
        <input type="hidden" name="bookingRequestId" value={bookingRequestId} />
        <Button type="submit" variant="outline" disabled={pending}>
          <Send aria-hidden="true" />
          {t("send")}
        </Button>
        <ProgressDialog
          open={pending}
          title={t("progressTitle")}
          description={t("progressDescription")}
        />
        {state.status === "error" ? (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            {t(`errors.${state.reason}`)}
          </p>
        ) : null}
      </form>
    </section>
  );
}
