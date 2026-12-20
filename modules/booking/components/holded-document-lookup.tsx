"use client";

import { useActionState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ExternalLink, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { holdedEstimateUrl, holdedInvoiceUrl } from "@/lib/holded/links";
import {
  type HoldedDocumentLookupState,
  lookupHoldedDocumentsAction,
} from "@/modules/booking/actions/contact";

const IDLE: HoldedDocumentLookupState = { status: "idle" };

export function HoldedDocumentLookup({ bookingRequestId }: { bookingRequestId: string }) {
  const t = useTranslations("Bookings.detail.holdedLookup");
  const errors = useTranslations("Bookings.errors");
  const locale = useLocale();
  const [state, formAction, pending] = useActionState(lookupHoldedDocumentsAction, IDLE);
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });

  return (
    <div className="flex flex-col gap-3 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{t("title")}</h3>
          <p className="text-xs text-muted-foreground">{t("description")}</p>
        </div>
        <form action={formAction}>
          <input type="hidden" name="bookingRequestId" value={bookingRequestId} />
          <Button type="submit" variant="outline" size="sm" disabled={pending}>
            <Search aria-hidden="true" data-icon="inline-start" />
            {pending ? t("searching") : t("search")}
          </Button>
        </form>
      </div>
      <div aria-live="polite">
        {state.status === "error" ? (
          <p role="alert" className="text-sm text-red-700">
            {errors(state.reason)}
          </p>
        ) : null}
        {state.status === "found" ? (
          <div className="flex flex-col gap-2">
            {state.numbersUpdated > 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("numbersUpdated", { count: state.numbersUpdated })}
              </p>
            ) : null}
            {state.documents.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("none")}</p>
            ) : (
              <ul className="divide-y text-sm">
                {state.documents.map((document) => (
                  <li
                    key={document.holdedId}
                    className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0"
                  >
                    <span className="font-medium">{t(`types.${document.type}`)}</span>
                    <span>{document.number ?? t("unnumbered")}</span>
                    <span className="text-muted-foreground">
                      {[
                        document.date,
                        document.totalCents === null
                          ? null
                          : money.format(document.totalCents / 100),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <a
                      href={
                        document.type === "estimate"
                          ? holdedEstimateUrl(document.holdedId)
                          : holdedInvoiceUrl(document.holdedId)
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-muted-foreground hover:underline focus-visible:underline"
                    >
                      {t("open")}
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
