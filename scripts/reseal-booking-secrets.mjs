// Re-encrypts the stored integration credentials (IntegrationSettings) for the
// key derived from AUTH_SECRET. Use it when moving a database off the former
// BOOKING_SECRET_KEY, or after rotating AUTH_SECRET. It prints SQL and never
// prints a key or a credential.
//
// 1. Export the sealed rows (hex) to a file:
//      SELECT json_agg(json_build_object('provider', "provider",
//        'ciphertext', encode("secretCiphertext", 'hex'), 'iv', encode("secretIv", 'hex'),
//        'authTag', encode("secretAuthTag", 'hex')))
//      FROM "IntegrationSettings" WHERE "secretCiphertext" IS NOT NULL;
// 2. node scripts/reseal-booking-secrets.mjs --rows rows.json \
//      (--from-key-file old-key.b64 | --from-auth-secret-file old-auth-secret) \
//      --to-auth-secret-file new-auth-secret > reseal.sql
// 3. Apply reseal.sql in one transaction, then deploy with the new AUTH_SECRET.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

import { deriveBookingEnvelopeKey } from "../lib/booking/envelope-key.ts";

const { values } = parseArgs({
  options: {
    rows: { type: "string" },
    "from-key-file": { type: "string" },
    "from-auth-secret-file": { type: "string" },
    "to-auth-secret-file": { type: "string" },
  },
});

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const readSecret = (path) => readFileSync(path, "utf8").replace(/\r?\n$/u, "");

if (!values.rows || !values["to-auth-secret-file"])
  fail("--rows and --to-auth-secret-file are required");
if (Boolean(values["from-key-file"]) === Boolean(values["from-auth-secret-file"])) {
  fail("Pass exactly one of --from-key-file or --from-auth-secret-file");
}

const fromKey = values["from-key-file"]
  ? Buffer.from(readSecret(values["from-key-file"]), "base64")
  : deriveBookingEnvelopeKey(readSecret(values["from-auth-secret-file"]));
if (fromKey.length !== 32) fail("The source key must be 32 bytes");
const toAuthSecret = readSecret(values["to-auth-secret-file"]);
if (toAuthSecret.length < 32) fail("The new AUTH_SECRET must be at least 32 characters");
const toKey = deriveBookingEnvelopeKey(toAuthSecret);

const rows = JSON.parse(readFileSync(values.rows, "utf8")) ?? [];
const statements = rows.map((row) => {
  if (!/^[A-Z_]+$/u.test(row.provider)) fail("Unexpected provider name");
  const decipher = createDecipheriv("aes-256-gcm", fromKey, Buffer.from(row.iv, "hex"));
  decipher.setAuthTag(Buffer.from(row.authTag, "hex"));
  let plaintext;
  try {
    plaintext = Buffer.concat([
      decipher.update(Buffer.from(row.ciphertext, "hex")),
      decipher.final(),
    ]);
  } catch {
    fail(`${row.provider}: the source key does not open this credential`);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", toKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  plaintext.fill(0);
  return `UPDATE "IntegrationSettings" SET "secretCiphertext" = '\\x${ciphertext.toString("hex")}', "secretIv" = '\\x${iv.toString("hex")}', "secretAuthTag" = '\\x${cipher.getAuthTag().toString("hex")}' WHERE "provider" = '${row.provider}' AND "secretIv" = '\\x${row.iv}';`;
});

process.stdout.write(["BEGIN;", ...statements, "COMMIT;", ""].join("\n"));
process.stderr.write(`Resealed ${statements.length} credential(s)\n`);
