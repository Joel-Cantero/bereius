BEGIN;

ALTER TABLE "BookingRequest" ALTER COLUMN "state" DROP DEFAULT;

WITH restored AS (
  UPDATE "BookingRequest"
  SET "state" = 'AWAITING_PAYMENT', "updatedAt" = CURRENT_TIMESTAMP
  WHERE "state" = 'EXPIRED'
  RETURNING "id"
)
INSERT INTO "BookingAuditEvent" ("id", "bookingRequestId", "fromState", "toState")
SELECT gen_random_uuid()::text, "id", 'EXPIRED', 'AWAITING_PAYMENT'
FROM restored;

-- Keep the existing type and values for historical audit rows only.
ALTER TYPE "BookingState" RENAME TO "BookingAuditState";
CREATE TYPE "BookingState" AS ENUM ('IN_REVIEW', 'AWAITING_PAYMENT', 'CONFIRMED', 'INVOICED', 'COMPLETED', 'REJECTED', 'CANCELLED');

ALTER TABLE "BookingRequest"
  ALTER COLUMN "state" TYPE "BookingState" USING ("state"::text::"BookingState"),
  ALTER COLUMN "state" SET DEFAULT 'IN_REVIEW';

COMMIT;
