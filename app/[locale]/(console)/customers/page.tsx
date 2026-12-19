import type { Metadata } from "next";
import { z } from "zod";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { ConsolePage } from "@/components/console-page";
import { redirect } from "@/i18n/navigation";
import { noIndexMetadata } from "@/lib/seo";
import { requireBookingActor, AuthorizationError } from "@/modules/booking/authorization";
import { parseLoginLocale } from "@/modules/login/schema";
import { CustomerDirectory, DelegateForm } from "@/modules/customers/components/customer-controls";
import {
  getCustomerDirectory,
  getCustomerDelegates,
} from "@/modules/customers/services/management";
import {
  listBookingCustomers,
  CUSTOMER_DIRECTORY_PAGE_SIZE,
} from "@/modules/customers/services/booking-directory";

interface Props {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ principal?: string; q?: string; page?: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const locale = parseLoginLocale((await params).locale);
  const t = await getTranslations({ locale, namespace: "Customers" });
  return noIndexMetadata({ title: t("title"), description: t("title") });
}

export default async function CustomersPage({ params, searchParams }: Props) {
  const locale = parseLoginLocale((await params).locale);
  setRequestLocale(locale);
  try {
    await requireBookingActor("ADMINISTRATOR");
  } catch (error) {
    if (error instanceof AuthorizationError)
      redirect({
        href:
          error.code === "forbidden"
            ? "/bookings"
            : { pathname: "/login", query: { callbackUrl: "/customers" } },
        locale,
      });
    throw error;
  }
  const t = await getTranslations({ locale, namespace: "Customers" });
  const rawSearch = await searchParams;
  const parsedPage = z.coerce
    .number()
    .int()
    .min(1)
    .safeParse(rawSearch.page ?? "1");
  const parsedSearch = z
    .string()
    .trim()
    .max(100)
    .safeParse(rawSearch.q ?? "");
  const search = parsedSearch.success ? parsedSearch.data : "";
  const page = parsedPage.success ? parsedPage.data : 1;
  const [directory, bookingCustomers] = await Promise.all([
    getCustomerDirectory()
      .then((items) => ({ items, unavailable: false }))
      .catch(() => ({ items: [], unavailable: true })),
    listBookingCustomers({ search, page }),
  ]);
  const selection = z.coerce.number().int().positive().safeParse(rawSearch.principal);
  const selected = selection.success
    ? directory.items.find((principal) => principal.id === selection.data)
    : undefined;
  const delegates = selected
    ? await getCustomerDelegates(selected.id, selected.holded_contact_id)
        .then((items) => ({ items, unavailable: false }))
        .catch(() => ({ items: [], unavailable: true }))
    : { items: [], unavailable: false };
  const pageCount = Math.max(1, Math.ceil(bookingCustomers.total / CUSTOMER_DIRECTORY_PAGE_SIZE));
  const pageHref = (nextPage: number) => ({
    pathname: "/customers" as const,
    query: {
      ...(search ? { q: search } : {}),
      ...(rawSearch.principal ? { principal: rawSearch.principal } : {}),
      page: String(nextPage),
    },
  });
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });

  return (
    <ConsolePage>
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("bookingDirectoryDescription")}</p>
      </header>

      <section aria-labelledby="booking-customers-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="booking-customers-heading" className="text-lg font-semibold">
              {t("bookingDirectory")}
            </h2>
            <p role="status" className="text-sm text-muted-foreground">
              {t("bookingCount", { count: bookingCustomers.total })}
            </p>
          </div>
          <form method="get" className="flex w-full max-w-md gap-2">
            {rawSearch.principal ? (
              <input type="hidden" name="principal" value={rawSearch.principal} />
            ) : null}
            <label htmlFor="booking-customer-search" className="sr-only">
              {t("bookingSearch")}
            </label>
            <Input
              id="booking-customer-search"
              name="q"
              type="search"
              maxLength={100}
              defaultValue={search}
              placeholder={t("bookingSearch")}
            />
            <Button type="submit" variant="outline">
              {t("search")}
            </Button>
          </form>
        </div>
        {!parsedSearch.success || !parsedPage.success ? (
          <p role="alert" className="text-sm text-destructive">
            {t("invalidSearch")}
          </p>
        ) : null}
        {bookingCustomers.customers.length ? (
          <>
            <div className="overflow-hidden rounded-md border">
              <Table>
                <TableCaption className="sr-only">{t("bookingDirectory")}</TableCaption>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("bookingColumns.customer")}</TableHead>
                    <TableHead>{t("bookingColumns.bookings")}</TableHead>
                    <TableHead>{t("bookingColumns.lastStay")}</TableHead>
                    <TableHead>
                      <span className="sr-only">{t("openBooking")}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bookingCustomers.customers.map((customer) => (
                    <TableRow key={customer.id}>
                      <TableCell className="whitespace-normal">
                        <span className="font-medium">{customer.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {customer.taxId} · {customer.email}
                        </span>
                      </TableCell>
                      <TableCell className="tabular-nums">{customer.bookingCount}</TableCell>
                      <TableCell className="whitespace-normal">
                        {customer.lastStay
                          ? `${dateFormat.format(customer.lastStay.startDate)} – ${dateFormat.format(customer.lastStay.endDate)}`
                          : t("bookingNoStay")}
                      </TableCell>
                      <TableCell>
                        {customer.lastStay ? (
                          <Link
                            className="text-sm underline underline-offset-4"
                            href={`/bookings/${customer.lastStay.id}`}
                          >
                            {t("openBooking")}
                          </Link>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            <nav
              aria-label={t("bookingDirectory")}
              className="flex items-center justify-between gap-3"
            >
              <span className="text-sm text-muted-foreground">
                {t("pagination.page", { page, pages: pageCount })}
              </span>
              <div className="flex gap-2">
                <Button
                  nativeButton={false}
                  variant="outline"
                  disabled={page <= 1}
                  render={<Link href={pageHref(Math.max(1, page - 1))} />}
                >
                  {t("pagination.previous")}
                </Button>
                <Button
                  nativeButton={false}
                  variant="outline"
                  disabled={page >= pageCount}
                  render={<Link href={pageHref(Math.min(pageCount, page + 1))} />}
                >
                  {t("pagination.next")}
                </Button>
              </div>
            </nav>
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{t("bookingEmpty")}</p>
        )}
      </section>

      <details className="rounded-lg border bg-card p-4">
        <summary className="cursor-pointer font-semibold">{t("wordpressTools")}</summary>
        <div className="mt-5 flex flex-col gap-6">
          {directory.unavailable ? <p role="status">{t("unavailable")}</p> : null}
          <div className="grid min-w-0 gap-8 lg:grid-cols-[18rem_minmax(0,1fr)]">
            <CustomerDirectory
              principals={directory.items.map(({ id, name, email, managed }) => ({
                id,
                name,
                email,
                managed,
              }))}
              selectedId={selected?.id}
            />
            <section className="flex min-w-0 flex-col gap-6">
              {selected ? (
                <>
                  <header className="flex flex-col gap-2">
                    <h2 className="break-words text-xl font-semibold">{selected.name}</h2>
                    <p className="break-all text-sm">{selected.email}</p>
                    <p className="text-sm text-muted-foreground">
                      {selected.meta.holded_vat_number}
                    </p>
                    <p className="break-words text-sm text-muted-foreground">
                      {[
                        selected.meta.billing_address_1,
                        selected.meta.billing_city,
                        selected.meta.billing_postcode,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                  </header>
                  <h3 className="font-semibold">{t("delegates")}</h3>
                  {delegates.unavailable ? (
                    <p role="alert">{t("unavailable")}</p>
                  ) : (
                    <>
                      {delegates.items.map((delegate) => (
                        <article
                          key={`${delegate.id}:${delegate.generation}:${delegate.status}`}
                          className="flex min-w-0 flex-col gap-4 border-b pb-6"
                        >
                          <header className="flex flex-wrap items-center gap-2">
                            <h4 className="break-words font-medium">
                              {delegate.first_name} {delegate.last_name}
                            </h4>
                            <Badge variant="secondary">{t(`statuses.${delegate.status}`)}</Badge>
                            <Badge variant="outline">
                              {t(`projection.${delegate.projection_status}`)}
                            </Badge>
                          </header>
                          <DelegateForm
                            principalId={selected.id}
                            contactId={selected.holded_contact_id}
                            delegate={delegate}
                          />
                        </article>
                      ))}
                      {!delegates.items.length ? (
                        <p className="text-sm text-muted-foreground">{t("noDelegates")}</p>
                      ) : null}
                      <details>
                        <summary className="cursor-pointer font-medium">{t("invite")}</summary>
                        <div className="mt-4">
                          <DelegateForm
                            principalId={selected.id}
                            contactId={selected.holded_contact_id}
                          />
                        </div>
                      </details>
                    </>
                  )}
                </>
              ) : (
                <p className="text-sm text-muted-foreground">{t("selectCustomer")}</p>
              )}
            </section>
          </div>
        </div>
      </details>
    </ConsolePage>
  );
}
