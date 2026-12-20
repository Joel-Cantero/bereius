"use client";

import { useActionState, useId, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Send } from "lucide-react";

import { ProgressDialog } from "@/components/progress-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { DecisionActionState } from "@/modules/booking/actions/decisions";
import { calculateFinalSettlement } from "@/modules/booking/services/pricing";

const IDLE: DecisionActionState = { status: "idle" };

export function FinalSettlementForm({
  action,
  bookingRequestId,
  startDate,
  endDate,
  headcount,
  unitPriceCents,
  advanceCents,
  depositCents,
  estimateTotalCents,
  retryWarning,
}: {
  action: (previous: DecisionActionState, formData: FormData) => Promise<DecisionActionState>;
  bookingRequestId: string;
  startDate: string;
  endDate: string;
  headcount: number;
  /** Null when the booking was never quoted here; the operator enters the agreed price. */
  unitPriceCents: number | null;
  advanceCents: number;
  depositCents: number;
  estimateTotalCents: number | null;
  /** A previous send ended without a confirmed outcome; Holded must be checked first. */
  retryWarning: boolean;
}) {
  const t = useTranslations("Bookings.finalSettlement");
  const errors = useTranslations("Bookings.errors");
  const locale = useLocale();
  const id = useId();
  const [state, formAction, pending] = useActionState(action, IDLE);
  const [finalHeadcount, setFinalHeadcount] = useState(String(headcount));
  const [creditDeposit, setCreditDeposit] = useState(true);
  const [agreedUnitPrice, setAgreedUnitPrice] = useState("");
  const money = (cents: number) =>
    new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" }).format(cents / 100);

  const parsedHeadcount = Number(finalHeadcount);
  const priceCents =
    unitPriceCents ??
    (/^\d{1,6}([.,]\d{1,2})?$/.test(agreedUnitPrice.trim())
      ? Math.round(Number(agreedUnitPrice.trim().replace(",", ".")) * 100)
      : null);
  let settlement: ReturnType<typeof calculateFinalSettlement> | null = null;
  if (priceCents !== null && Number.isInteger(parsedHeadcount) && parsedHeadcount >= 1) {
    try {
      settlement = calculateFinalSettlement({
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        actualHeadcount: parsedHeadcount,
        agreedUnitPriceCents: priceCents,
        paidAdvanceCents: advanceCents,
        paidDepositCents: depositCents,
        creditDeposit,
      });
    } catch {
      settlement = null;
    }
  }
  const payable = settlement !== null && settlement.balanceCents > 0;

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="bookingRequestId" value={bookingRequestId} />
      <p className="text-sm text-muted-foreground">{t("description")}</p>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-headcount`} className="text-sm font-medium">
          {t("headcount")}
        </label>
        <Input
          id={`${id}-headcount`}
          name="finalHeadcount"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          required
          value={finalHeadcount}
          onChange={(event) => setFinalHeadcount(event.target.value)}
          className="max-w-32"
        />
        <p className="text-xs text-muted-foreground">{t("headcountHint", { count: headcount })}</p>
      </div>
      {unitPriceCents === null ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-price`} className="text-sm font-medium">
            {t("unitPrice")}
          </label>
          <Input
            id={`${id}-price`}
            name="agreedUnitPrice"
            inputMode="decimal"
            pattern="\d{1,6}([.,]\d{1,2})?"
            required
            value={agreedUnitPrice}
            onChange={(event) => setAgreedUnitPrice(event.target.value)}
            className="max-w-32"
          />
          <p className="text-xs text-muted-foreground">
            {estimateTotalCents !== null
              ? t("unitPriceHintWithTotal", { total: money(estimateTotalCents) })
              : t("unitPriceHint")}
          </p>
        </div>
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
