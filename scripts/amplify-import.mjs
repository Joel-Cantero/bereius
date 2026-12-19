import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Client } from "pg";

// Ordered by foreign keys. Session grants, temporary codes, rate limits and
// OAuth credentials do not cross the identity boundary.
const tables = [
  "User",
  "PolicyAcceptance",
  "Customer",
  "CustomerAdminEvent",
  "CustomerSyncRun",
  "BookingRequest",
  "BookingAuditEvent",
  "BookingOperationEvent",
  "CalendarBookingLink",
  "CalendarBookingAuditEvent",
  "GoogleCalendarBookingEvent",
  "HoldedDocument",
  "DocumentDelivery",
  "DocumentIssuance",
  "HoldedTreasuryAccount",
  "BankMovement",
  "BankSyncRun",
  "BankSyncIncident",
  "BankReconciliationProposal",
  "BankPaymentOperation",
  "Payment",
  "IntegrationSettings",
  "IntakeCursor",
  "IntegrationJob",
];

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

function aws(...args) {
  const result = spawnSync("aws", [...args, "--output", "json", "--no-cli-pager"], {
    encoding: "utf8",
  });
  requireState(result.status === 0, `AWS ${args[0]} ${args[1]} failed`);
  return JSON.parse(result.stdout);
}

function snapshot() {
  // Keep each row as PostgreSQL JSON text; JS numbers cannot preserve bigint.
  const statements = tables.map(
    (name) => `SELECT coalesce(json_agg(row_to_json(t)::text), '[]') FROM public."${name}" t;`,
  );
  return [
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
    "SET LOCAL TIME ZONE 'UTC';",
    `SELECT count(*) FROM public."Account";`,
    `SELECT count(*) FROM public."IntegrationJob" WHERE status = 'CLAIMED';`,
    `SELECT count(*) FROM public."BankPaymentOperation" WHERE status IN ('IN_FLIGHT', 'UNKNOWN');`,
    `SELECT count(*) FROM public."BankSyncRun" WHERE status = 'RUNNING';`,
    ...statements,
    "COMMIT;",
  ].join("\n");
}

async function transfer() {
  const [environment, action] = process.argv.slice(2);
  requireState(
    ["preview", "production"].includes(environment) && ["check", "apply"].includes(action),
    "Usage: amplify-import.mjs preview|production check|apply",
  );
  const arn = process.env.BEREIUS_APP_ARN;
  const app = aws("amplifygen3", "app", "get", "--app", "bereius");
  requireState(
    arn && app.App.AppArn === arn && app.Backend.Status === "READY",
    "Wrong or unavailable app",
  );
  const target = ["--app", "bereius", "--env", environment];
  const info = aws("amplifygen3", "backend", "info", ...target);
  requireState(
    info.BranchArn.startsWith(`${arn}/environment/${environment}/branch/`),
    "Branch mismatch",
  );
  const relay = aws("amplifygen3", "db", "token", "--branch-arn", info.BranchArn);
  requireState(
    relay.sslmode === "verify-full" && relay.user === "amplify_admin",
    "Invalid database relay",
  );
  const db = new Client({
    host: relay.host,
    port: relay.port,
    database: relay.database,
    user: relay.user,
    password: relay.token,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
  });
  await db.connect();
  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL TIME ZONE 'UTC'");
    await db.query("SET LOCAL lock_timeout = '5s'");
    const locked = [...tables, "Account"].map((name) => `public."${name}"`).join(", ");
    await db.query(`LOCK TABLE ${locked} IN SHARE ROW EXCLUSIVE MODE`);
    const input = await Array.fromAsync(process.stdin.setEncoding("utf8"));
    const lines = input.join("").trim().split("\n");
    requireState(
      lines.length === tables.length + 4 && lines.slice(0, 4).every((line) => line === "0"),
      "Invalid source, unreviewed provider accounts or in-flight work",
    );
    const identities = JSON.parse(process.env.BEREIUS_IDENTITY_MAP ?? "{}");
    for (const [index, name] of tables.entries()) {
      const table = `public."${name}"`;
      const records = JSON.parse(lines[index + 4]);
      requireState(
        Array.isArray(records) && records.every((row) => typeof row === "string"),
        "Invalid rows",
      );
      const existing = await db.query(`SELECT 1 FROM ${table} LIMIT 1`);
      requireState(!existing.rowCount, `${name} is not empty`);
      // One statement also preserves self-referencing BankSyncRun rows.
      const inserted = await db.query(
        `INSERT INTO ${table}
        SELECT (json_populate_record(NULL::${table}, item::json)).* FROM unnest($1::text[]) item`,
        [records],
      );
      requireState(inserted.rowCount === records.length, `Row count mismatch: ${name}`);
      const difference = await db.query(
        `SELECT 1 FROM (
        SELECT item::jsonb FROM unnest($1::text[]) item EXCEPT ALL SELECT to_jsonb(t) FROM ${table} t
      ) missing LIMIT 1`,
        [records],
      );
      requireState(!difference.rowCount, `Row contents differ: ${name}`);
      console.log(`${name}: ${records.length} verified`);
    }
    const users = await db.query(
      `SELECT id, "normalizedEmail" FROM public."User" WHERE status='ACTIVE'`,
    );
    const linked = await db.query(`SELECT 1 FROM public."Account" LIMIT 1`);
    requireState(
      !linked.rowCount && users.rowCount === Object.keys(identities).length,
      "Identity map mismatch",
    );
    for (const user of users.rows) {
      const subject = identities[user.id];
      requireState(
        typeof subject === "string" && subject.length > 0,
        "Missing explicit user mapping",
      );
      const match = await db.query(
        `SELECT id FROM auth."user"
        WHERE id=$1 AND lower(email)=$2 AND "emailVerified"`,
        [subject, user.normalizedEmail],
      );
      requireState(match.rowCount === 1, "Unverified or conflicting Amplify identity");
      await db.query(
        `INSERT INTO public."Account" (id,"userId",type,provider,"providerAccountId")
        VALUES ($1,$2,'email','amplify-gen3',$3)`,
        [randomUUID(), user.id, subject],
      );
    }
    await db.query(action === "apply" ? "COMMIT" : "ROLLBACK");
    console.log(action === "apply" ? "Committed" : "Rehearsal rolled back");
  } finally {
    await db.end();
  }
}

if (process.argv[2] === "snapshot-sql") {
  console.log(snapshot());
} else {
  transfer().catch((error) => {
    // Database errors and malformed input may include complete records.
    console.error(
      "Import stopped:",
      error.code ?? (error.constructor === Error ? error.message : "invalid input"),
    );
    process.exitCode = 1;
  });
}
