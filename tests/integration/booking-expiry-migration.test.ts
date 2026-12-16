// @vitest-environment node

import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { Client } from "pg";
import { describe, expect, it } from "vitest";

const migrationRoot = path.join(process.cwd(), "prisma/migrations");
const migrationName = "20261216094500_retire_booking_expiry";

async function applyMigration(client: Client, directory: string) {
  const sql = await readFile(path.join(migrationRoot, directory, "migration.sql"), "utf8");
  // Some migrations use a new enum value immediately after adding it.
  const enumAddition = sql.match(/^(ALTER TYPE [^;]+ ADD VALUE(?: IF NOT EXISTS)? [^;]+;)\s*/u);
  if (enumAddition) await client.query(enumAddition[1]);
  await client.query(sql.slice(enumAddition?.[0].length ?? 0));
}

describe.skipIf(process.env.RUN_INTEGRATION_TESTS !== "true")("retiring automatic booking expiry", () => {
  it("restores only expired bookings, preserves their audit and does not record payment or confirmation", async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is required");

    const schema = `booking_expiry_${randomUUID().replaceAll("-", "")}`;
    const client = new Client({ connectionString });
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      const migrations = (await readdir(migrationRoot, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && entry.name < migrationName)
        .map((entry) => entry.name)
        .sort();
      for (const migration of migrations) await applyMigration(client, migration);

      await client.query(`
        INSERT INTO "Customer" ("id", "taxId", "name", "email", "updatedAt")
        VALUES ('customer', 'SYNTHETIC', 'Test Customer', 'fixture@example.test', NOW());

        INSERT INTO "BookingRequest" (
          "id", "gravityEntryId", "customerId", "state", "boardType", "startDate", "endDate",
          "headcount", "paymentDueAt", "submittedAt", "updatedAt"
        ) VALUES
          ('expired-booking', 'form-1', 'customer', 'EXPIRED', 'SELF_CATERING',
            DATE '2027-01-02', DATE '2027-01-05', 30, TIMESTAMP '2026-12-10', NOW(), NOW()),
          ('cancelled-booking', 'form-2', 'customer', 'CANCELLED', 'SELF_CATERING',
            DATE '2027-01-02', DATE '2027-01-05', 30, NULL, NOW(), NOW());

        INSERT INTO "BookingAuditEvent" ("id", "bookingRequestId", "fromState", "toState", "createdAt")
        VALUES ('old-expiry', 'expired-booking', 'AWAITING_PAYMENT', 'EXPIRED', TIMESTAMP '2026-12-11');
      `);

      await applyMigration(client, migrationName);

      const bookings = await client.query(`
        SELECT "id", "state", "paymentDueAt"::date::text AS "dueDate"
        FROM "BookingRequest" ORDER BY "id"
      `);
      expect(bookings.rows).toEqual([
        { id: "cancelled-booking", state: "CANCELLED", dueDate: null },
        { id: "expired-booking", state: "AWAITING_PAYMENT", dueDate: "2026-12-10" },
      ]);

      const history = await client.query('SELECT "id", "bookingRequestId", "fromState", "toState" FROM "BookingAuditEvent" ORDER BY "createdAt"');
      expect(history.rows).toEqual([
        { id: "old-expiry", bookingRequestId: "expired-booking", fromState: "AWAITING_PAYMENT", toState: "EXPIRED" },
        { id: expect.any(String), bookingRequestId: "expired-booking", fromState: "EXPIRED", toState: "AWAITING_PAYMENT" },
      ]);
      for (const table of ["Payment", "GoogleCalendarBookingEvent", "IntegrationJob"]) {
        expect((await client.query(`SELECT 1 FROM "${table}"`)).rows).toHaveLength(0);
      }

      await expect(client.query(`UPDATE "BookingRequest" SET "state" = 'EXPIRED' WHERE "id" = 'expired-booking'`))
        .rejects.toMatchObject({ code: "22P02" });
    } finally {
      try {
        await client.query("ROLLBACK");
        await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await client.end();
      }
    }
  });
});
