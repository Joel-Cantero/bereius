import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import en from "../../messages/en.json";
import es from "../../messages/es.json";
import ca from "../../messages/ca.json";
import { seedAuthenticatedUser, installAuthSessionCookie, cleanupAuthenticatedUsers } from "./helpers/authenticated-user";

test.describe.configure({ mode: "serial" });
test.afterAll(async () => { await cleanupAuthenticatedUsers(); });

function getPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required for customer E2E fixtures");
  return new Pool({ connectionString });
}

async function openWordPressTools(page: Page, messages: typeof en.Customers) {
  const search = page.getByRole("searchbox", { name: messages.search, exact: true });
  if (!(await search.isVisible())) {
    await page.getByText(messages.wordpressTools, { exact: true }).click();
  }
  return search;
}

async function configureWordPress(page: Page, route: string, messages: typeof en.Customers) {
  await page.goto(`${route.replace(/\/customers$/, "")}/bookings/settings`);
  await page.getByText(messages.settings, { exact: true }).click();
  const form = page.locator("form").filter({ has: page.getByLabel(messages.username, { exact: true }) });
  await form.getByLabel(messages.origin).fill("https://wordpress.example.test");
  await form.getByLabel(messages.username).fill("synthetic-service");
  await form.getByLabel(messages.password).fill("test-only-application-password");
  await form.getByRole("button", { name: messages.save, exact: true }).click();
  await expect(form.getByRole("status").filter({ hasText: messages.outcomes.saved })).toBeVisible();
  await page.goto(route);
}

async function openFiscalCustomer(page: Page, messages: typeof en.Customers) {
  const search = await openWordPressTools(page, messages);
  await search.fill("fiscal@example");
  await page.getByRole("link", { name: /Synthetic fiscal customer/ }).click();
  await expect(page).toHaveURL(/[?&]principal=100001(?:&|$)/);
  await openWordPressTools(page, messages);
  await expect(page.getByRole("heading", { name: "Synthetic fiscal customer" })).toBeVisible();
}

for (const [locale, messages, route] of [["en", en, "/customers"], ["es", es, "/es/customers"], ["ca", ca, "/ca/customers"]] as const) {
  test(`administrator customers in ${locale}`, async ({ page, context, baseURL }) => {
    test.skip(!process.env.E2E_PROVIDER_HTTP_URL, "Requires local WordPress provider fixture");
    const actor = await seedAuthenticatedUser();
    const pool = getPool();
    try { await pool.query('UPDATE "User" SET "role" = $2 WHERE "id" = $1', [actor.userId, "ADMINISTRATOR"]); }
    finally { await pool.end(); }
    await installAuthSessionCookie(context, actor.sessionToken, baseURL!);
    await page.goto(route);
    await expect(page.getByRole("heading", { name: messages.Customers.title, exact: true })).toBeVisible();
    await configureWordPress(page, route, messages.Customers);
    await openFiscalCustomer(page, messages.Customers);
    if (locale === "en") {
      await page.locator("summary").filter({ hasText: messages.Customers.invite }).click();
      await page.getByLabel(messages.Customers.fields.first_name).fill("Synthetic");
      await page.getByLabel(messages.Customers.fields.last_name).fill("Delegate");
      await page.getByLabel(messages.Customers.fields.email, { exact: true }).fill("delegate@example.test");
      await page.getByLabel(messages.Customers.fields.phone).fill("600000000");
      await page.getByRole("button", { name: messages.Customers.invite }).click();
      await expect(page.getByText(messages.Customers.statuses.pending, { exact: true })).toBeVisible();
      const delegate = page.getByRole("article").filter({ hasText: "Synthetic Delegate" });
      await delegate.getByRole("button", { name: messages.Customers.resend }).click();
      await expect(delegate.getByRole("status")).toHaveText(messages.Customers.outcomes.saved);
      await delegate.getByLabel(messages.Customers.fields.phone).fill("600000001");
      await delegate.getByRole("button", { name: messages.Customers.save, exact: true }).click();
      await expect(delegate.getByLabel(messages.Customers.fields.phone)).toHaveValue("600000001");
      await delegate.getByRole("button", { name: messages.Customers.revoke }).click();
      await page.getByRole("dialog").getByRole("button", { name: messages.Customers.revoke }).click();
      await expect(page.getByText(messages.Customers.statuses.revoked, { exact: true })).toBeVisible();
      await delegate.getByRole("button", { name: messages.Customers.reinvite }).click();
      await expect(page.getByText(messages.Customers.statuses.pending, { exact: true })).toBeVisible();
    }
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await page.screenshot({ path: test.info().outputPath("customers-desktop.png"), fullPage: true });
  });
}

test("operator cannot access customer administration", async ({ page, context, baseURL }) => {
  const actor = await seedAuthenticatedUser();
  await installAuthSessionCookie(context, actor.sessionToken, baseURL!);
  await page.goto("/customers");
  await expect(page).toHaveURL(/\/bookings/);
  await expect(page.getByRole("link", { name: en.Console.links.customers.label, exact: true })).toHaveCount(0);
});

test("customers fit the narrow viewport @mobile", async ({ page, context, baseURL }) => {
  test.skip(!process.env.E2E_PROVIDER_HTTP_URL, "Requires local WordPress provider fixture");
  const actor = await seedAuthenticatedUser();
  const pool = getPool();
  try { await pool.query('UPDATE "User" SET "role" = $2 WHERE "id" = $1', [actor.userId, "ADMINISTRATOR"]); }
  finally { await pool.end(); }
  await installAuthSessionCookie(context, actor.sessionToken, baseURL!);
  await page.goto("/ca/customers");
  await expect(page.getByRole("heading", { name: ca.Customers.title, exact: true })).toBeVisible();
  await configureWordPress(page, "/ca/customers", ca.Customers);
  await openFiscalCustomer(page, ca.Customers);
  await page.locator("summary").filter({ hasText: ca.Customers.invite }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("customers-mobile.png"), fullPage: true });
});