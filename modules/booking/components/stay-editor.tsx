"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { CalendarDays } from "lucide-react";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { StayActionState } from "@/modules/booking/actions/decisions";

const fields = ["startDate", "endDate", "headcount"] as const;
type StayFields = Record<(typeof fields)[number], string>;

export function StayEditor({ stay, action }: {
  stay: StayFields;
  action: (previous: StayActionState, formData: FormData) => Promise<StayActionState>;
}) {
  const t = useTranslations("Bookings.stayEditor");
  const errors = useTranslations("Bookings.errors");
  const actions = useTranslations("Bookings.actions");
  const id = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(stay);
  const [showResult, setShowResult] = useState(false);
  const [state, formAction, pending] = useActionState<StayActionState, FormData>(async (previous, formData) => {
    const result = await action(previous, formData);
    setShowResult(true);
    if (result.status === "done") setOpen(false);
    return result;
  }, { status: "idle" });

  useEffect(() => {
    if (showResult && state.status === "invalid_stay") {
      formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
    }
  }, [showResult, state]);

  return (
    <div className="flex flex-col items-start gap-2">
      <Dialog
        open={open}
        onOpenChange={(next, details) => {
          if (pending) {
            details.cancel();
            return;
          }
          if (next) {
            setDraft(stay);
            setShowResult(false);
          }
          setOpen(next);
        }}
      >
        <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>
          <CalendarDays data-icon="inline-start" aria-hidden="true" />
          {t("title")}
        </DialogTrigger>
        <DialogContent closeLabel={actions("cancelEdit")} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <form action={formAction} ref={formRef} className="mt-5">
            {showResult && state.status === "error" ? (
              <Alert variant="destructive" role="alert" className="mb-4">
                <AlertDescription>{errors(state.reason)}</AlertDescription>
              </Alert>
            ) : null}
            <FieldGroup className="gap-4 sm:grid sm:grid-cols-2">
              {fields.map((field) => {
                const invalid = showResult && state.status === "invalid_stay" && state.fields.includes(field);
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
                      }}
                      disabled={pending}
                      aria-invalid={invalid}
                      aria-describedby={invalid ? `${fieldId}-error` : undefined}
                    />
                    {invalid ? <FieldError id={`${fieldId}-error`}>{t(`invalid.${field}`)}</FieldError> : null}
                  </Field>
                );
              })}
            </FieldGroup>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={pending} />}>
                {actions("cancelEdit")}
              </DialogClose>
              <Button type="submit" disabled={pending}>{pending ? t("saving") : actions("submit")}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {showResult && state.status === "done" ? <p role="status" className="text-sm text-muted-foreground">{t("saved")}</p> : null}
    </div>
  );
}
