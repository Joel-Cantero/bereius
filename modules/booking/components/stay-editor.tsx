"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { StayActionState } from "@/modules/booking/actions/decisions";
import { useActionDialog } from "@/modules/booking/components/booking-more-actions";

const fields = ["startDate", "endDate", "headcount"] as const;
type StayFields = Record<(typeof fields)[number], string>;

export type StayEditorNotice =
  | "noEstimate"
  | "estimate"
  | "resend"
  | "noResend"
  | "paymentWindow"
  | "advanceKept"
  | "calendar"
  | "calendarLink";

export function StayEditor({
  stay,
  action,
  notices,
  locale,
}: {
  stay: StayFields;
  action: (previous: StayActionState, formData: FormData) => Promise<StayActionState>;
  notices: StayEditorNotice[];
  locale: string;
}) {
  const t = useTranslations("Bookings.stayEditor");
  const errors = useTranslations("Bookings.errors");
  const actions = useTranslations("Bookings.actions");
  const dialog = useActionDialog();
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(stay);
  const [showResult, setShowResult] = useState(false);
  const [state, formAction, pending] = useActionState<StayActionState, FormData>(
    async (previous, formData) => {
      const result = await action(previous, formData);
      setShowResult(true);
      if (result.status === "done") dialog?.close(t("saved"));
      return result;
    },
    { status: "idle" },
  );
  const setBusy = dialog?.setBusy;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });

  useEffect(() => {
    setBusy?.(pending);
  }, [pending, setBusy]);

  useEffect(() => {
    if (showResult && state.status === "invalid_stay") {
      formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
    }
  }, [showResult, state]);

  const overlap = showResult && state.status === "overlap" ? state : null;

  return (
    <form action={formAction} ref={formRef} className="flex flex-col gap-4">
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
        {notices.map((notice) => (
          <li key={notice}>{t(`notices.${notice}`)}</li>
        ))}
      </ul>
      {showResult && state.status === "error" ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{errors(state.reason)}</AlertDescription>
        </Alert>
      ) : null}
      {showResult && state.status === "saved_with_warning" ? (
        <Alert role="alert">
          <AlertTitle>{t("savedWithWarning")}</AlertTitle>
          <AlertDescription>{t(`warnings.${state.warning}`)}</AlertDescription>
        </Alert>
      ) : null}
      {overlap ? (
        <Alert role="alert">
          <AlertTitle>{t("overlap.title")}</AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {overlap.overlaps.map((other) => (
                <li key={`${other.customerName}:${other.startDate}`}>
                  {other.customerName} · {dateFormat.format(new Date(other.startDate))} –{" "}
                  {dateFormat.format(new Date(other.endDate))}
                </li>
              ))}
            </ul>
            <p className="mt-2">{t("overlap.hint")}</p>
          </AlertDescription>
        </Alert>
      ) : null}
      <FieldGroup className="gap-4 sm:grid sm:grid-cols-2">
        {fields.map((field) => {
          const invalid =
            showResult && state.status === "invalid_stay" && state.fields.includes(field);
          const fieldId = `${id}-${field}`;
          const isCount = field === "headcount";
          return (
            <Field key={field} data-invalid={invalid} data-disabled={pending}>
              <FieldLabel htmlFor={fieldId}>{t(field)}</FieldLabel>
              <Input
                id={fieldId}
                name={field}
                type={isCount ? "number" : "date"}
                min={isCount ? 1 : undefined}
                max={isCount ? 10_000 : "9999-12-31"}
                step={isCount ? 1 : undefined}
                required
                value={draft[field]}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setDraft((current) => ({ ...current, [field]: value }));
                  if (overlap) setShowResult(false);
                }}
                disabled={pending}
                aria-invalid={invalid}
                aria-describedby={invalid ? `${fieldId}-error` : undefined}
              />
              {invalid ? (
                <FieldError id={`${fieldId}-error`}>{t(`invalid.${field}`)}</FieldError>
              ) : null}
            </Field>
          );
        })}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={() => dialog?.close()}>
          {actions("cancelEdit")}
        </Button>
        {overlap ? (
          <Button type="submit" name="acknowledgeOverlap" value="true" disabled={pending}>
            {pending ? t("saving") : t("overlap.confirm")}
          </Button>
        ) : (
          <Button type="submit" disabled={pending}>
            {pending ? t("saving") : actions("submit")}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
