"use client";

import { useActionState, useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Send } from "lucide-react";

import { ProgressDialog } from "@/components/progress-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DecisionActionState } from "@/modules/booking/actions/decisions";
import type { getFinalSettlementTerms } from "@/modules/booking/services/final-settlement";
import {
  calculateFinalSettlement,
  MAX_FINAL_UNITS,
  validFinalUnits,
} from "@/modules/booking/services/pricing";

const IDLE: DecisionActionState = { status: "idle" };

export function FinalSettlementForm({
  action,
  bookingRequestId,
  terms,
  advanceCents,
  depositCents,
  retryWarning,
}: {
  action: (previous: DecisionActionState, formData: FormData) => Promise<DecisionActionState>;
  bookingRequestId: string;
  terms: Extract<Awaited<ReturnType<typeof getFinalSettlementTerms>>, { status: "ready" }>;
  advanceCents: number;
  depositCents: number;
  /** A previous send ended without a confirmed outcome; Holded must be checked first. */
  retryWarning: boolean;
}) {
  const t = useTranslations("Bookings.finalSettlement");
  const errors = useTranslations("Bookings.errors");
  const locale = useLocale();
  const id = useId();
  const [state, formAction, pending] = useActionState(action, IDLE);
  const firstReplacement = terms.replacements.length === 1 ? terms.replacements[0] : null;
  const [replacementIndex, setReplacementIndex] = useState(
    firstReplacement ? String(firstReplacement.index) : "",
  );
  const [units, setUnits] = useState(String(terms.match?.units ?? firstReplacement?.units ?? ""));
  const [creditDeposit, setCreditDeposit] = useState(true);
  const [tariffSku, setTariffSku] = useState("");
  const currency = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
  const money = (cents: number) => currency.format(cents / 100);

  const parsedUnits = Number(units);
  const replaced =
    terms.match ?? terms.replacements.find(({ index }) => String(index) === replacementIndex);
  const rate = terms.match?.rate ?? terms.tariffs.find(({ sku }) => sku === tariffSku)?.rate;
  const settlement =
    rate && validFinalUnits(parsedUnits) && (replaced || terms.replacements.length === 0)
      ? calculateFinalSettlement({
          units: parsedUnits,
          rate,
          otherLinesCents: terms.subtotalCents - (replaced?.totalCents ?? 0),
          paidAdvanceCents: advanceCents,
          paidDepositCents: depositCents,
          creditDeposit,
        })
      : null;
  const payable = settlement !== null && settlement.balanceCents > 0;

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="bookingRequestId" value={bookingRequestId} />
      <input type="hidden" name="revision" value={terms.revision} />
      <p className="text-sm text-muted-foreground">{t("description")}</p>
      {terms.match ? (
        <p className="text-sm">
          {terms.estimateNumber ? `${terms.estimateNumber} · ` : null}
          {terms.match.name}
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-tariff`} className="text-sm font-medium">
              {t("tariff")}
            </label>
            <select
              id={`${id}-tariff`}
              name="tariffSku"
              className="min-h-8 rounded-lg border border-input bg-background px-2 text-sm focus-visible:ring-3 focus-visible:ring-ring/50"
              value={tariffSku}
              onChange={(event) => setTariffSku(event.target.value)}
              aria-describedby={`${id}-tariff-hint`}
              required
            >
              <option value="">{t("chooseTariff")}</option>
              {terms.tariffs.map(({ sku }) => (
                <option key={sku} value={sku}>
                  {t(sku.startsWith("pc") ? "fullBoard" : "selfCatering")} · {sku.toUpperCase()}
                </option>
              ))}
            </select>
            <p id={`${id}-tariff-hint`} className="text-xs text-muted-foreground">
              {t("tariffHint")}
            </p>
          </div>
          {terms.replacements.length > 1 ? (
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-line`} className="text-sm font-medium">
                {t("lineToReplace")}
              </label>
              <select
                id={`${id}-line`}
                name="replacementIndex"
                className="min-h-8 rounded-lg border border-input bg-background px-2 text-sm focus-visible:ring-3 focus-visible:ring-ring/50"
                value={replacementIndex}
                onChange={(event) => {
                  const index = event.target.value;
                  setReplacementIndex(index);
                  setUnits(
                    String(
                      terms.replacements.find((line) => String(line.index) === index)?.units ?? "",
                    ),
                  );
                }}
                required
              >
                <option value="">{t("chooseLine")}</option>
                {terms.replacements.map(({ index, name, totalCents }) => (
                  <option key={index} value={index}>
                    {t("lineOption", {
                      number: index + 1,
                      name: name ?? "",
                      total: money(totalCents),
                    })}
                  </option>
                ))}
              </select>
            </div>
          ) : firstReplacement ? (
            <input type="hidden" name="replacementIndex" value={firstReplacement.index} />
          ) : null}
        </>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-units`} className="text-sm font-medium">
          {t("units")}
        </label>
        <Input
          id={`${id}-units`}
          name="units"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_FINAL_UNITS}
          step={1}
          required
          value={units}
          onChange={(event) => setUnits(event.target.value)}
          aria-describedby={`${id}-units-hint`}
          className="max-w-32"
        />
        <p id={`${id}-units-hint`} className="text-xs text-muted-foreground">
          {replaced?.units != null ? t("originalUnits", { count: replaced.units }) : t("unitsHint")}
        </p>
      </div>
      {rate ? (
        <p className="text-sm">
          {t(rate.taxIncluded ? "unitPriceGross" : "unitPriceNet", {
            price: new Intl.NumberFormat(locale, {
              style: "currency",
              currency: "EUR",
              maximumFractionDigits: 8,
            }).format(rate.price),
          })}
        </p>
      ) : null}
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="creditDeposit"
          checked={creditDeposit}
          onChange={(event) => setCreditDeposit(event.target.checked)}
          className="mt-0.5 size-4"
        />
        <span>
          <span className="font-medium">{t("houseClean")}</span>
          <span className="block text-xs text-muted-foreground">{t("houseCleanHint")}</span>
        </span>
      </label>
      {settlement ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border p-3 text-sm">
          <dt className="text-muted-foreground">{t("stay", { units: settlement.units })}</dt>
          <dd className="text-right tabular-nums">{money(settlement.stayTotalCents)}</dd>
          <dt className="text-muted-foreground">{t("advance")}</dt>
          <dd className="text-right tabular-nums">−{money(settlement.paidAdvanceCents)}</dd>
          {settlement.creditedDepositCents > 0 ? (
            <>
              <dt className="text-muted-foreground">{t("deposit")}</dt>
              <dd className="text-right tabular-nums">−{money(settlement.creditedDepositCents)}</dd>
            </>
          ) : null}
          <dt className="border-t pt-1 font-medium">{t("balance")}</dt>
          <dd className="border-t pt-1 text-right font-medium tabular-nums">
            {money(settlement.balanceCents)}
          </dd>
        </dl>
      ) : null}
      {settlement && !payable ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {t("noBalance")}
        </p>
      ) : null}
      {retryWarning ? (
        <p role="alert" className="text-sm">
          {t("retryWarning")}
        </p>
      ) : null}
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {errors(state.reason)}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || !payable} className="self-start">
        <Send aria-hidden="true" />
        {t("send")}
      </Button>
      <ProgressDialog
        open={pending}
        title={t("progressTitle")}
        description={t("progressDescription")}
      />
    </form>
  );
}
