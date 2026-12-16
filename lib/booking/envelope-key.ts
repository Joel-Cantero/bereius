import { hkdfSync } from "node:crypto";

const INFO = "bereius/booking-envelope/v1";

/**
 * AES-256-GCM key for the integration credentials stored in the database. It
 * is derived from AUTH_SECRET with a dedicated HKDF label, so it needs no
 * configuration of its own and is never equal to the secret it comes from.
 * Rotating AUTH_SECRET therefore requires resealing the stored credentials
 * (`scripts/reseal-booking-secrets.mjs`).
 */
export function deriveBookingEnvelopeKey(authSecret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", authSecret, "", INFO, 32));
}
