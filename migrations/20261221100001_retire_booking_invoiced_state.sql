-- retire booking invoiced state: invoiced bookings now await their final payment
ALTER TABLE public."BookingRequest" ALTER COLUMN "state" DROP DEFAULT;

CREATE TYPE public."BookingState_new" AS ENUM ('IN_REVIEW', 'AWAITING_PAYMENT', 'CONFIRMED', 'REVIEWING_STAY', 'AWAITING_FINAL_PAYMENT', 'COMPLETED', 'REJECTED', 'CANCELLED');

CREATE TEMPORARY TABLE "_invoiced_bookings" ON COMMIT DROP AS
SELECT "id" FROM public."BookingRequest" WHERE "state" = 'INVOICED';

ALTER TABLE public."BookingRequest"
  ALTER COLUMN "state" TYPE public."BookingState_new"
  USING (CASE WHEN "state"::text = 'INVOICED' THEN 'AWAITING_FINAL_PAYMENT' ELSE "state"::text END)::public."BookingState_new";

UPDATE public."BookingRequest" SET "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" IN (SELECT "id" FROM "_invoiced_bookings");

INSERT INTO public."BookingAuditEvent" ("id", "bookingRequestId", "fromState", "toState")
SELECT gen_random_uuid()::text, "id", 'INVOICED', 'AWAITING_FINAL_PAYMENT'
FROM "_invoiced_bookings";

ALTER TYPE public."BookingState" RENAME TO "BookingState_old";
ALTER TYPE public."BookingState_new" RENAME TO "BookingState";
DROP TYPE public."BookingState_old";

ALTER TABLE public."BookingRequest" ALTER COLUMN "state" SET DEFAULT 'IN_REVIEW';
