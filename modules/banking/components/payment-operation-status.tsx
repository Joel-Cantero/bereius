"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { Play } from "lucide-react";

import { ProgressDialog } from "@/components/progress-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type {
  BankPaymentOperationSummary,
  ReconciliationActionState,
} from "@/modules/banking/types";

const IDLE: ReconciliationActionState = { status: "idle" };
const RESUMABLE = ["PENDING", "IN_FLIGHT", "FAILED"];

type ResumeAction = (
  previous: ReconciliationActionState,
  data: FormData,
) => Promise<ReconciliationActionState>;

function ResumeForm({
  bookingRequestId,
  resumeAction,
  namespace,
}: {
  bookingRequestId: string;
  resumeAction: ResumeAction;
  namespace: string;
}) {
  const t = useTranslations(namespace);
  const errors = useTranslations("BankMovements.proposals.errors");
  const [state, formAction, pending] = useActionState(resumeAction, IDLE);

  return (
    <form action={formAction} className="flex flex-col items-start gap-2">
      <input type="hidden" name="bookingRequestId" value={bookingRequestId} />
      <Button type="submit" variant="outline" disabled={pending}>
        <Play aria-hidden="true" />
        {t("resume")}
      </Button>
      <ProgressDialog
        open={pending}
        title={t("progressTitle")}
        description={t("progressDescription")}
      />
      {state.status === "error" ? (
        <p role="alert" className="text-sm">
          {errors(state.reason)}
        </p>
      ) : null}
    </form>
  );
}

export function PaymentOperationStatus({
  operation,
  resumeAction,
  final = false,
}: {
  operation: BankPaymentOperationSummary;
  resumeAction?: ResumeAction;
  /** The post-stay payment that completes the booking, rather than the advance. */
  final?: boolean;
}) {
  const namespace = final ? "BankMovements.finalPayment" : "BankMovements.payment";
  const t = useTranslations(namespace);

  return (
    <Alert
      variant={
        ["UNKNOWN", "BLOCKED", "FAILED"].includes(operation.status) ? "destructive" : "default"
      }
    >
      <AlertDescription className="flex flex-col gap-2">
        <p role="status">{t(`statuses.${operation.status}`)}</p>
        <p>{t("stage", { stage: t(`stages.${operation.stage}`) })}</p>
        {resumeAction && RESUMABLE.includes(operation.status) ? (
          <ResumeForm
            bookingRequestId={operation.bookingRequestId}
            resumeAction={resumeAction}
            namespace={namespace}
          />
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
