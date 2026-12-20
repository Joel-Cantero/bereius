-- Invoiced bookings are now awaiting their final payment; no document is sent.
BEGIN;

ALTER TABLE "BookingRequest" ALTER COLUMN "state" DROP DEFAULT;

CREATE TYPE "BookingState_new" AS ENUM ('IN_REVIEW', 'AWAITING_PAYMENT', 'CONFIRMED', 'REVIEWING_STAY', 'AWAITING_FINAL_PAYMENT', 'COMPLETED', 'REJECTED', 'CANCELLED');

CREATE TEMPORARY TABLE "_invoiced_bookings" ON COMMIT DROP AS
SELECT "id" FROM "BookingRequest" WHERE "state" = 'INVOICED';

ALTER TABLE "BookingRequest"
  ALTER COLUMN "state" TYPE "BookingState_new"
  USING (CASE WHEN "state"::text = 'INVOICED' THEN 'AWAITING_FINAL_PAYMENT' ELSE "state"::text END)::"BookingState_new";

UPDATE "BookingRequest" SET "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" IN (SELECT "id" FROM "_invoiced_bookings");

INSERT INTO "BookingAuditEvent" ("id", "bookingRequestId", "fromState", "toState")
SELECT gen_random_uuid()::text, "id", 'INVOICED', 'AWAITING_FINAL_PAYMENT'
FROM "_invoiced_bookings";

ALTER TYPE "BookingState" RENAME TO "BookingState_old";
ALTER TYPE "BookingState_new" RENAME TO "BookingState";
DROP TYPE "BookingState_old";

ALTER TABLE "BookingRequest" ALTER COLUMN "state" SET DEFAULT 'IN_REVIEW';

COMMIT;
