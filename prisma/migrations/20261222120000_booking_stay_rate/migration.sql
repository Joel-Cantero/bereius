ALTER TABLE "BookingRequest" ADD COLUMN "stayRate" JSONB;
ALTER TYPE "BookingOperationEventType" ADD VALUE 'STAY_RATE_CONFIRMED';
