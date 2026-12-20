import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { ConsolePage } from "@/components/console-page";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { HomeHero } from "@/components/home-hero";
import { parseLoginLocale } from "@/modules/login/schema";
import { getEnv } from "@/lib/env";
import { publicPageMetadata } from "@/lib/seo";
import { buildConsoleNavigation } from "@/modules/console/navigation";
import { getConsoleDashboard } from "@/modules/console/services/dashboard";
import { ArrowRight, ClipboardCheck, CreditCard, Landmark, Sparkles } from "lucide-react";

type HomePageProps = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: HomePageProps): Promise<Metadata> {
  const locale = parseLoginLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "Metadata" });
  const { BRAND } = getEnv();
  return publicPageMetadata({
    origin: BRAND.canonicalOrigin,
    siteName: BRAND.productName,
    locale,
    pathname: "/",
    title: t("title"),
    description: t("description"),
  });
}

export default async function Home({ params }: HomePageProps) {
  const locale = parseLoginLocale((await params).locale);
  setRequestLocale(locale);
  const navigation = await buildConsoleNavigation(locale);

  if (!navigation) {
    const t = await getTranslations("HomePage");

    return (
      <main className="flex w-full flex-1 flex-col">
        <HomeHero labels={{ title: t("title"), login: t("navigation.login") }} />
      </main>
    );
  }

  const t = await getTranslations({ locale, namespace: "Console" });
  const dashboard = await getConsoleDashboard();
  const dateFormat = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeZone: "UTC",
  });
  const money = new Intl.NumberFormat(locale, { style: "currency", currency: "EUR" });
  const minor = (value: string) => money.format(Number(value) / 100);
  const stats = [
    {
      label: t("dashboard.review"),
      value: dashboard.counts.review,
      href: { pathname: "/bookings", query: { state: "IN_REVIEW" } },
      icon: ClipboardCheck,
      tone: "text-amber-700 dark:text-amber-400",
    },
    {
      label: t("dashboard.awaitingPayment"),
      value: dashboard.counts.awaitingPayment,
      href: { pathname: "/bookings", query: { state: "AWAITING_PAYMENT" } },
      icon: CreditCard,
      tone: "text-primary",
    },
  ];

  return (
    <ConsolePage className="gap-8">
      <header className="flex flex-col gap-3 border-b pb-6">
        <p className="flex items-center gap-2 text-sm font-medium text-primary">
          <Sparkles aria-hidden="true" />
          {t("dashboard.eyebrow")}
        </p>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-3xl font-semibold tracking-tight">{t("dashboard.title")}</h1>
            <p className="max-w-2xl text-sm text-muted-foreground">{t("subtitle")}</p>
          </div>
          <Badge variant="outline" className="font-normal tabular-nums">
            {dateFormat.format(new Date(`${dashboard.today}T00:00:00.000Z`))}
          </Badge>
        </div>
      </header>

      <section aria-label={t("dashboard.needsAttention")} className="grid gap-3 sm:grid-cols-2">
        {stats.map(({ label, value, href, icon: Icon, tone }) => (
          <Link
            key={label}
            href={href}
            className="group rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Card className="h-full transition-colors group-hover:border-primary/40 group-hover:bg-card/80">
              <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
                <Icon aria-hidden="true" className={`size-4 ${tone}`} />
              </CardHeader>
              <CardContent>
                <p className="text-3xl font-semibold tabular-nums">{value}</p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </section>

      <section aria-labelledby="suggestions-heading">
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="flex flex-col gap-1">
              <CardTitle id="suggestions-heading" className="flex items-center gap-2">
                <Landmark aria-hidden="true" className="size-4 text-primary" />
                {t("dashboard.suggestions.title")}
              </CardTitle>
              <p className="text-sm text-muted-foreground">
                {t("dashboard.suggestions.description")}
              </p>
            </div>
            {dashboard.suggestionTotal > 0 ? (
              <Badge variant="secondary" className="tabular-nums">
                {dashboard.suggestionTotal}
              </Badge>
            ) : null}
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {dashboard.suggestions.length ? (
              <ul className="divide-y">
                {dashboard.suggestions.map((suggestion) => (
                  <li key={suggestion.bookingRequestId}>
                    <Link
                      href={`/bookings/${suggestion.bookingRequestId}#payments-heading`}
                      className="group flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 outline-none first:pt-0 last:pb-0 focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2 font-medium">
                          {suggestion.customerName}
                          <Badge variant="outline" className="font-normal">
                            {t(`dashboard.suggestions.${suggestion.kind}`)}
                          </Badge>
                          {suggestion.candidate.estimateReferenceFound ? (
                            <Badge variant="secondary" className="font-normal">
                              {t("dashboard.suggestions.reference")}
                            </Badge>
                          ) : null}
                        </span>
                        <span className="text-sm text-muted-foreground">
                          {t("dashboard.suggestions.stay", {
                            dates: `${dateFormat.format(suggestion.startDate)} – ${dateFormat.format(suggestion.endDate)}`,
                          })}
                        </span>
                        {suggestion.candidate.narrative ? (
                          <span className="truncate text-sm text-muted-foreground">
                            {suggestion.candidate.narrative}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex items-center gap-3 text-sm">
                        <span className="flex flex-col items-end gap-0.5">
                          <span className="font-medium tabular-nums">
                            {minor(suggestion.candidate.amountMinor)}
                          </span>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {t("dashboard.suggestions.received", {
                              date: dateFormat.format(
                                new Date(`${suggestion.candidate.bookingDate}T00:00:00.000Z`),
                              ),
                              expected: minor(suggestion.candidate.expectedAmountMinor),
                            })}
                          </span>
                        </span>
                        <ArrowRight
                          aria-hidden="true"
                          className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                        />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{t("dashboard.suggestions.none")}</p>
            )}
            {dashboard.suggestionTotal > dashboard.suggestions.length ? (
              <p className="text-sm text-muted-foreground">
                {t("dashboard.suggestions.more", {
                  count: dashboard.suggestionTotal - dashboard.suggestions.length,
                })}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </section>

      <section className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(18rem,0.65fr)]">
        <Card>
          <CardHeader>
            <CardTitle>{t("dashboard.nextArrivals")}</CardTitle>
          </CardHeader>
          <CardContent>
            {dashboard.arrivals.length ? (
              <ul className="divide-y">
                {dashboard.arrivals.map((booking) => (
                  <li key={booking.id}>
                    <Link
                      href={`/bookings/${booking.id}`}
                      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 outline-none first:pt-0 last:pb-0 focus-visible:rounded-sm focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <span className="font-medium">{booking.customerName}</span>
                      <span className="text-sm text-muted-foreground">
                        {t("dashboard.arrival", {
                          people: booking.headcount,
                          dates: `${dateFormat.format(booking.startDate)} – ${dateFormat.format(booking.endDate)}`,
                        })}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{t("dashboard.noArrivals")}</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("dashboard.needsAttention")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Link
              href="/bookings"
              className="rounded-lg border p-3 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {t("dashboard.openQueue")}
            </Link>
            <Link
              href="/bank-movements"
              className="rounded-lg border p-3 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {t("dashboard.openPayments")}
            </Link>
            <Link
              href="/calendar"
              className="rounded-lg border p-3 text-sm font-medium outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {t("dashboard.openCalendar")}
            </Link>
          </CardContent>
        </Card>
      </section>
    </ConsolePage>
  );
}
