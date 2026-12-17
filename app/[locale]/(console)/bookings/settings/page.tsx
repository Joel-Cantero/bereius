import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { noIndexMetadata } from "@/lib/seo";
import { ConsolePage } from "@/components/console-page";
import { saveTreasuryAccountAction } from "@/modules/banking/actions/settings";
import { TreasuryAccountSettings } from "@/modules/banking/components/treasury-account-settings";
import {
  defaultBankImportStartDate,
  getTreasuryAccountSettings,
  listTreasuryAccountOptions,
} from "@/modules/banking/services/accounts";
import {
  saveBookingMailSettings,
  saveCalendarSettings,
  saveGravityFormsSettings,
  saveHoldedSettings,
  testIntegration,
} from "@/modules/booking/actions/settings";
import { AuthorizationError, requireBookingActor } from "@/modules/booking/authorization";
import {
  BookingMailSettingsForm,
  GravityFormsSettingsForm,
  HoldedSettingsForm,
} from "@/modules/booking/components/settings-forms";
import { DEFAULT_GRAVITY_FORM_FIELDS } from "@/modules/booking/schema";
import {
  listIntegrationStatus,
  readHoldedCatalogues,
  readIntegrationConfig,
} from "@/modules/booking/services/settings";
import { getLoginPathForLocale, parseLoginLocale } from "@/modules/login/schema";
import { CalendarSettingsForm } from "@/modules/calendar/components/calendar-settings-form";
import { GoogleCalendarSettingsForm } from "@/modules/calendar/components/google-calendar-settings-form";
import { saveGoogleCalendarSettings } from "@/modules/booking/actions/settings";
import {
  CustomerSyncControls,
  WordpressSettingsForm,
} from "@/modules/customers/components/customer-controls";
import { wordpressConfigSchema } from "@/modules/customers/schema";
import { customerRunHistory } from "@/modules/customers/services/management";

interface SettingsPageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: SettingsPageProps): Promise<Metadata> {
  const locale = parseLoginLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "Bookings.settings" });

  return noIndexMetadata({ title: t("title"), description: t("description") });
}

export default async function BookingSettingsPage({ params }: SettingsPageProps) {
  const locale = parseLoginLocale((await params).locale);
  setRequestLocale(locale);

  try {
    await requireBookingActor("ADMINISTRATOR");
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.code === "forbidden") redirect("/bookings");
      redirect(
        `${getLoginPathForLocale(locale)}?callbackUrl=${encodeURIComponent("/bookings/settings")}`,
      );
    }
    throw error;
  }

  const t = await getTranslations({ locale, namespace: "Bookings.settings" });
  const queue = await getTranslations({ locale, namespace: "Bookings.queue" });
  const customers = await getTranslations({ locale, namespace: "Customers" });
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });

  const [
    statuses,
    holded,
    gravityForms,
    mail,
    googleCalendar,
    catalogues,
    treasuryOptions,
    treasurySettings,
    wordpress,
    customerHistory,
  ] = await Promise.all([
    listIntegrationStatus(),
    readIntegrationConfig("HOLDED"),
    readIntegrationConfig("GRAVITY_FORMS"),
    readIntegrationConfig("BOOKING_MAIL"),
    readIntegrationConfig("GOOGLE_CALENDAR"),
    readHoldedCatalogues(),
    listTreasuryAccountOptions(),
    getTreasuryAccountSettings(),
    readIntegrationConfig("WORDPRESS"),
    customerRunHistory(),
  ]);

  const statusFor = (
    provider:
      | "HOLDED"
      | "GRAVITY_FORMS"
      | "BOOKING_MAIL"
      | "CALENDAR_ICS"
      | "GOOGLE_CALENDAR"
      | "WORDPRESS",
  ) =>
    statuses.find((status) => status.provider === provider);
  const wordpressSettings = wordpressConfigSchema.safeParse(wordpress);
  const resultsSchema = z.array(
    z.object({
      contactId: z.string(),
      principalId: z.number().optional(),
      kind: z.enum(["create", "update", "unchanged", "conflict", "orphan_review"]),
    }),
  );
  const customerDateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "short",
    timeStyle: "short",
  });

  return (
    <ConsolePage className="max-w-5xl gap-10">
      <div className="flex flex-col gap-2">
        <Link href="/bookings" className="text-sm underline">
          {queue("title")}
        </Link>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("description")}</p>
      </div>

      <ul className="flex flex-col gap-1 text-sm">
        {statuses.map((status) => (
          <li key={status.provider}>
            <span className="font-medium">{t(`providers.${status.provider}`)}</span>{" "}
            {status.configured ? t("configured") : t("notConfigured")}
            {" · "}
            {status.verifiedAt
              ? t("verifiedAt", { date: dateFormat.format(status.verifiedAt) })
              : t("neverVerified")}
          </li>
        ))}
      </ul>

      <CalendarSettingsForm
        action={saveCalendarSettings}
        onTest={testIntegration.bind(null, "CALENDAR_ICS")}
        configured={statusFor("CALENDAR_ICS")?.configured ?? false}
      />

      <GoogleCalendarSettingsForm
        action={saveGoogleCalendarSettings}
        onTest={testIntegration.bind(null, "GOOGLE_CALENDAR")}
        calendarId={typeof googleCalendar?.calendarId === "string" ? googleCalendar.calendarId : undefined}
        configured={statusFor("GOOGLE_CALENDAR")?.configured ?? false}
        hasSecret={statusFor("GOOGLE_CALENDAR")?.hasSecret ?? false}
      />

      <HoldedSettingsForm
        action={saveHoldedSettings}
        onTest={testIntegration}
        config={holded}
        hasSecret={statusFor("HOLDED")?.hasSecret ?? false}
        catalogues={catalogues}
      />

      <TreasuryAccountSettings
        status={treasuryOptions.status}
        options={treasuryOptions.options}
        current={treasurySettings}
        defaultImportStartDate={defaultBankImportStartDate()}
        action={saveTreasuryAccountAction}
      />

      <GravityFormsSettingsForm
        action={saveGravityFormsSettings}
        onTest={testIntegration}
        config={gravityForms}
        hasSecret={statusFor("GRAVITY_FORMS")?.hasSecret ?? false}
        defaultFieldMap={DEFAULT_GRAVITY_FORM_FIELDS}
      />

      <BookingMailSettingsForm
        action={saveBookingMailSettings}
        onTest={testIntegration}
        config={mail}
        hasSecret={statusFor("BOOKING_MAIL")?.hasSecret ?? false}
      />

      <section className="flex flex-col gap-5 border-t pt-8">
        <header className="flex flex-col gap-2">
          <h2 className="text-xl font-semibold">{t("providers.WORDPRESS")}</h2>
          <p className="text-sm text-muted-foreground">{customers("wordpressDescription")}</p>
        </header>
        <WordpressSettingsForm
          config={wordpressSettings.success ? wordpressSettings.data : null}
          hasSecret={statusFor("WORDPRESS")?.hasSecret ?? false}
        />
        <CustomerSyncControls
          writesEnabled={wordpressSettings.success && wordpressSettings.data.writesEnabled}
        />
        <section className="flex flex-col gap-3 border-t pt-6">
          <h3 className="text-lg font-semibold">{customers("history")}</h3>
          {!customerHistory.length ? (
            <p className="text-sm text-muted-foreground">{customers("noRuns")}</p>
          ) : null}
          {customerHistory.map((run) => {
            const parsed = resultsSchema.safeParse(run.results);
            const results = parsed.success ? parsed.data : [];
            return (
              <details key={run.id} className="border-b pb-3">
                <summary className="cursor-pointer text-sm">
                  {customerDateFormat.format(run.startedAt)} · {customers(`modes.${run.mode}`)} ·{" "}
                  {customers(`runStatuses.${run.status}`)}
                </summary>
                <div className="mt-3 flex flex-wrap gap-3">
                  {(["create", "update", "unchanged", "conflict", "orphan_review"] as const).map(
                    (kind) => (
                      <span key={kind} className="text-sm">
                        {customers(`changes.${kind}`)}:{" "}
                        {results.filter((result) => result.kind === kind).length}
                      </span>
                    ),
                  )}
                </div>
                {run.failureCode ? (
                  <p className="mt-2 text-sm">{customers("runFailed")}</p>
                ) : null}
                <ul className="mt-2 flex flex-col gap-1">
                  {results
                    .filter(
                      (result) =>
                        result.kind === "conflict" || result.kind === "orphan_review",
                    )
                    .slice(0, 100)
                    .map((result, index) => (
                      <li key={index} className="break-all text-sm">
                        {result.contactId} · {customers(`changes.${result.kind}`)}
                      </li>
                    ))}
                </ul>
              </details>
            );
          })}
        </section>
      </section>
    </ConsolePage>
  );
}
