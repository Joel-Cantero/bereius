import { randomUUID } from "node:crypto";

import { test, expect } from "@playwright/test";
import { Pool } from "pg";
import enMessages from "../../messages/en.json";
import esMessages from "../../messages/es.json";
import caMessages from "../../messages/ca.json";

import {
  cleanupAuthenticatedUsers,
  installAuthSessionCookie,
  seedAuthenticatedUser,
} from "./helpers/authenticated-user";

function getPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required for booking review E2E fixtures");
  }
  return new Pool({ connectionString });
}

const seededCustomerIds: string[] = [];

interface SeededBooking {
  id: string;
  customerName: string;
}

async function seedBookingRequest(): Promise<SeededBooking> {
  const pool = getPool();
  const suffix = randomUUID().slice(0, 8);
  const customerId = `cust_${randomUUID()}`;
  const bookingId = `book_${randomUUID()}`;
  const customerName = `Colla ${suffix}`;

  try {
    await pool.query(
      `INSERT INTO "Customer"
         ("id","taxId","name","email","phone","addressLine","city","province","postalCode","createdAt","updatedAt")
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW(),NOW())`,
      [
        customerId,
        `E2E${suffix}`.toUpperCase(),
        customerName,
        `group-${suffix}@example.test`,
        "600000000",
        "Carrer Example, 3",
        "Barcelona",
        "Barcelona",
        "08014",
      ],
    );

    await pool.query(
      `INSERT INTO "BookingRequest"
         ("id","gravityEntryId","customerId","state","boardType","startDate","endDate",
          "headcount","submittedAt","createdAt","updatedAt")
       VALUES ($1,$2,$3,'IN_REVIEW','SELF_CATERING','2027-06-01','2027-06-03',40,NOW(),NOW(),NOW())`,
      [bookingId, `e2e-${suffix}`, customerId],
    );
  } finally {
    await pool.end();
  }

  seededCustomerIds.push(customerId);
  return { id: bookingId, customerName };
}

async function readBookingState(bookingId: string): Promise<string | undefined> {
  const pool = getPool();
  try {
    const result = await pool.query<{ state: string }>(
      `SELECT "state" FROM "BookingRequest" WHERE "id" = $1`,
      [bookingId],
    );
    return result.rows[0]?.state;
  } finally {
    await pool.end();
  }
}

async function readAuditTrail(bookingId: string) {
  const pool = getPool();
  try {
    const result = await pool.query<{
      toState: string;
      actorUserId: string | null;
      reason: string | null;
    }>(
      `SELECT "toState","actorUserId","reason" FROM "BookingAuditEvent"
       WHERE "bookingRequestId" = $1 ORDER BY "createdAt" ASC`,
      [bookingId],
    );
    return result.rows;
  } finally {
    await pool.end();
  }
}

async function readQuoteJobs(bookingId: string): Promise<{ status: string; attempts: number }[]> {
  const pool = getPool();
  try {
    const result = await pool.query<{ status: string; attempts: number }>(
      `SELECT "status", "attempts" FROM "IntegrationJob" WHERE "idempotencyKey" = $1`,
      [`booking.quote:${bookingId}`],
    );
    return result.rows;
  } finally {
    await pool.end();
  }
}

test.afterEach(async () => {
  if (seededCustomerIds.length > 0) {
    const pool = getPool();
    try {
      await pool.query(
        `DELETE FROM "IntegrationJob" WHERE "idempotencyKey" IN (
           SELECT 'booking.quote:' || "id" FROM "BookingRequest" WHERE "customerId" = ANY($1)
         )`,
        [seededCustomerIds],
      );
      await pool.query(`DELETE FROM "BookingRequest" WHERE "customerId" = ANY($1)`, [
        seededCustomerIds,
      ]);
      await pool.query(`DELETE FROM "Customer" WHERE "id" = ANY($1)`, [seededCustomerIds]);
    } finally {
      await pool.end();
    }
    seededCustomerIds.length = 0;
  }
  await cleanupAuthenticatedUsers();
});

test("redirects signed-out booking routes to the localized login callback", async ({
  page,
}) => {
  const targets = [
    ["/bookings", "/login?callbackUrl=%2Fbookings"],
    ["/es/bookings", "/es/login?callbackUrl=%2Fbookings"],
    ["/ca/bookings", "/ca/login?callbackUrl=%2Fbookings"],
  ] as const;

  for (const [path, expected] of targets) {
    await page.goto(path);
    await expect(page).toHaveURL(
      new RegExp(`${expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    );
  }
});

test("keeps a non-administrator out of the integration settings", async ({
  page,
  context,
  baseURL,
}) => {
  const seeded = await seedAuthenticatedUser({ name: "Operator" });
  await installAuthSessionCookie(context, seeded.sessionToken, baseURL ?? "http://127.0.0.1:3100");

  await page.goto("/bookings/settings");

  await expect(page).toHaveURL(/\/bookings$/);
});

test("takes a request from review to awaiting payment and records the decision", async ({
  page,
  context,
  baseURL,
}) => {
  const seeded = await seedAuthenticatedUser({ name: "Operator" });
  await installAuthSessionCookie(context, seeded.sessionToken, baseURL ?? "http://127.0.0.1:3100");
  const booking = await seedBookingRequest();

  await page.goto("/bookings");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText(booking.customerName)).toBeVisible();

  await page.goto(`/bookings/${booking.id}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.getByRole("button", { name: "Approve", exact: true }).click();

  await expect.poll(() => readBookingState(booking.id)).toBe("AWAITING_PAYMENT");

  // Approving is the act of asking for the deposit, so it is one move.
  const events = await readAuditTrail(booking.id);
  expect(events.map((event) => event.toState)).toEqual(["AWAITING_PAYMENT"]);
  expect(events.every((event) => event.actorUserId === seeded.userId)).toBe(true);

  // The job remains as an audit record after the operator's immediate attempt.
  await expect.poll(() => readQuoteJobs(booking.id)).toEqual([{ status: "DEAD", attempts: 1 }]);
  await expect(page.getByText(enMessages.Bookings.errors.quote_processing_failed)).toBeVisible();
});

test("approves a request without sending the quote email", async ({ page, context, baseURL }) => {
  const seeded = await seedAuthenticatedUser({ name: "Operator" });
  await installAuthSessionCookie(context, seeded.sessionToken, baseURL ?? "http://127.0.0.1:3100");
  const booking = await seedBookingRequest();

  await page.goto(`/es/bookings/${booking.id}`);
  const { actions, detail } = esMessages.Bookings;
  await page.getByRole("button", { name: detail.moreActions }).click();
  await page.getByRole("menuitem", { name: actions.approveWithoutEmail }).click();
  await page.getByRole("dialog", { name: actions.approveWithoutEmail })
    .getByRole("button", { name: actions.approveWithoutEmail }).click();

  await expect.poll(() => readBookingState(booking.id)).toBe("AWAITING_PAYMENT");
  await expect(page.getByText(esMessages.Bookings.errors.quote_processing_failed)).toBeVisible();
  const pool = getPool();
  try {
    const result = await pool.query<{ payload: unknown; paymentDueAt: Date | null }>(
      `SELECT j."payload", b."paymentDueAt" FROM "BookingRequest" b
       JOIN "IntegrationJob" j ON j."idempotencyKey" = 'booking.quote:' || b."id"
       WHERE b."id" = $1`,
      [booking.id],
    );
    expect(result.rows).toEqual([
      { payload: { bookingRequestId: booking.id, send: false }, paymentDueAt: null },
    ]);
  } finally {
    await pool.end();
  }
});

test("@mobile changes the stay from the more actions menu without issuing the contract while the booking is in review", async ({ page, context, baseURL }) => {
  const seeded = await seedAuthenticatedUser({ name: "Operator" });
  await installAuthSessionCookie(context, seeded.sessionToken, baseURL ?? "http://127.0.0.1:3100");
  const booking = await seedBookingRequest();
  const { actions, detail, stayEditor, operations } = caMessages.Bookings;

  await page.goto(`/ca/bookings/${booking.id}`);
  const openEditor = async () => {
    await page.getByRole("button", { name: detail.moreActions }).click();
    await page.getByRole("menuitem", { name: stayEditor.title }).click();
  };
  await openEditor();
  const dialog = page.getByRole("dialog", { name: stayEditor.title });
  const arrival = dialog.getByLabel(stayEditor.startDate);
  const departure = dialog.getByLabel(stayEditor.endDate);
  await arrival.fill("2027-10-30");
  await departure.fill("2027-10-29");
  await dialog.getByLabel(stayEditor.headcount).fill("25");
  const save = dialog.getByRole("button", { name: actions.submit });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText(stayEditor.invalid.endDate);
  await expect(departure).toBeFocused();
  await expect(arrival).toHaveValue("2027-10-30");

  await departure.fill("2027-11-02");
  await save.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: stayEditor.saved })).toBeVisible();
  await expect(page.getByRole("region", { name: detail.history })).toContainText(operations.events.STAY_CHANGED);
  expect(await readBookingState(booking.id)).toBe("IN_REVIEW");
  expect(await readQuoteJobs(booking.id)).toEqual([]);

  await page.reload();
  await openEditor();
  await expect(arrival).toHaveValue("2027-10-30");
  await expect(departure).toHaveValue("2027-11-02");
  await expect(dialog.getByLabel(stayEditor.headcount)).toHaveValue("25");
});

test("requires a reason to reject and records it", async ({ page, context, baseURL }) => {
  const seeded = await seedAuthenticatedUser({ name: "Operator" });
  await installAuthSessionCookie(context, seeded.sessionToken, baseURL ?? "http://127.0.0.1:3100");
  const booking = await seedBookingRequest();

  await page.goto(`/bookings/${booking.id}`);

  const { actions, detail } = enMessages.Bookings;
  await page.getByRole("button", { name: detail.moreActions }).click();
  await page.getByRole("menuitem", { name: actions.reject }).click();
  const dialog = page.getByRole("dialog", { name: actions.reject });
  const reason = dialog.getByLabel("Reason");
  await expect(reason).toBeVisible();
  await expect(reason).toHaveAttribute("required", "");
  await reason.fill("The dates are no longer available");
  await dialog.getByRole("button", { name: actions.reject }).click();

  await expect.poll(() => readBookingState(booking.id)).toBe("REJECTED");

  const events = await readAuditTrail(booking.id);
  const rejection = events.find((event) => event.toState === "REJECTED");
  expect(rejection?.reason).toBe("The dates are no longer available");
});

for (const [locale, messages] of Object.entries({ en: enMessages, es: esMessages, ca: caMessages })) {
  for (const mobile of [false, true]) {
    test(`${mobile ? "@mobile " : ""}recovers a dead quote and shows unified history in ${locale}`, async ({ page, context, baseURL }, testInfo) => {
      const seeded = await seedAuthenticatedUser({ name: "Operator" });
      await installAuthSessionCookie(context, seeded.sessionToken, baseURL ?? "http://127.0.0.1:3100");
      const booking = await seedBookingRequest();
      const pool = getPool();
      try {
        await pool.query(`UPDATE "BookingRequest" SET "state" = 'AWAITING_PAYMENT' WHERE "id" = $1`, [booking.id]);
        await pool.query(
          `INSERT INTO "IntegrationJob" ("id","kind","idempotencyKey","payload","status","attempts","updatedAt")
           VALUES ($1,'booking.quote',$2,$3::jsonb,'DEAD',6,NOW())`,
          [`job_${randomUUID()}`, `booking.quote:${booking.id}`, JSON.stringify({ bookingRequestId: booking.id })],
        );
        await pool.query(
          `INSERT INTO "BookingOperationEvent" ("id","bookingRequestId","type","failureCode")
           VALUES ($1,$2,'QUOTE_FAILED','incomplete_configuration')`,
          [`event_${randomUUID()}`, booking.id],
        );
        await pool.query(
          `INSERT INTO "BookingOperationEvent" ("id","bookingRequestId","type","failureCode","createdAt") VALUES
           ($1,$5,'DELIVERY_STARTED',NULL,'2026-09-30T12:01:00Z'),
           ($2,$5,'DELIVERY_ACCEPTED',NULL,'2026-09-30T12:02:00Z'),
           ($3,$5,'DELIVERY_STARTED',NULL,'2026-09-30T12:03:00Z'),
           ($4,$5,'DELIVERY_FAILED','invalid_request','2026-09-30T12:04:00Z')`,
          [randomUUID(), randomUUID(), randomUUID(), randomUUID(), booking.id],
        );
        await pool.query(
          `INSERT INTO "BookingAuditEvent" ("id","bookingRequestId","fromState","toState","reason","createdAt")
           VALUES ($1,$2,NULL,'IN_REVIEW','Initial review','2026-09-30T12:00:00Z')`,
          [randomUUID(), booking.id],
        );
        const prefix = locale === "en" ? "" : `/${locale}`;
        await page.goto(`${prefix}/bookings/${booking.id}`);
        const attention = page.getByRole("region", { name: messages.Bookings.detail.attention });
        const button = attention.getByRole("button", { name: messages.Bookings.actions.generateQuote });
        await expect(button).toBeEnabled();
        const logs = page.getByRole("region", { name: messages.Bookings.detail.history });
        await expect(logs).toContainText(messages.Bookings.operations.events.QUOTE_FAILED);
        await logs.getByRole("button", { name: messages.Bookings.operations.events.QUOTE_FAILED }).hover();
        await expect(page.getByRole("tooltip")).toContainText(messages.Bookings.operations.reasons.incomplete_configuration);
        await expect(logs.getByRole("listitem")).toHaveCount(4);
        await expect(logs).not.toContainText(messages.Bookings.operations.events.DELIVERY_STARTED);
        await expect(logs.getByRole("listitem").nth(0)).toContainText(messages.Bookings.operations.events.QUOTE_FAILED);
        await expect(logs.getByRole("listitem").nth(1)).toContainText(messages.Bookings.operations.events.DELIVERY_FAILED);
        await expect(logs.getByRole("listitem").nth(2)).toContainText(messages.Bookings.operations.events.DELIVERY_ACCEPTED);
        await expect(logs.getByRole("listitem").nth(3)).toContainText("Initial review");
        await expect(logs.getByRole("img", { name: messages.Bookings.operations.events.DELIVERY_ACCEPTED })).toHaveClass(/text-green-600/);
        const failed = logs.getByRole("button", { name: messages.Bookings.operations.events.DELIVERY_FAILED });
        await expect(failed.locator("svg")).toHaveClass(/text-red-600/);
        const errorTooltip = page.getByRole("tooltip").filter({ hasText: messages.Bookings.operations.reasons.invalid_request });
        await failed.hover();
        await expect(errorTooltip).toHaveAttribute("data-open", "");
        await logs.getByRole("heading").hover();
        await expect(errorTooltip).not.toHaveAttribute("data-open", "");
        await failed.focus();
        await expect(errorTooltip).toHaveAttribute("data-open", "");
        await button.click();
        await expect(page.getByText(messages.Bookings.errors.quote_processing_failed)).toBeVisible();
        await expect(button).toBeEnabled();
        await expect(page.getByRole("tooltip")).toHaveCount(0);
        await expect(logs).toContainText(messages.Bookings.operations.events.QUOTE_REQUESTED);
        await expect(logs.getByRole("listitem").first()).toContainText(messages.Bookings.operations.events.QUOTE_FAILED);
        expect(await readQuoteJobs(booking.id)).toEqual([{ status: "DEAD", attempts: 1 }]);
        const requests = await pool.query<{ actorUserId: string }>(
          `SELECT "actorUserId" FROM "BookingOperationEvent" WHERE "bookingRequestId" = $1 AND "type" = 'QUOTE_REQUESTED'`, [booking.id],
        );
        expect(requests.rows).toEqual([{ actorUserId: seeded.userId }]);
        expect(await readBookingState(booking.id)).toBe("AWAITING_PAYMENT");
        await page.screenshot({ path: testInfo.outputPath("quote-recovery.png"), fullPage: true });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      } finally {
        await pool.end();
      }
    });
  }
}
