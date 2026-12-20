ALTER TABLE public."BookingRequest" ADD COLUMN "stayRate" JSONB;
ALTER TYPE public."BookingOperationEventType" ADD VALUE 'STAY_RATE_CONFIRMED';
