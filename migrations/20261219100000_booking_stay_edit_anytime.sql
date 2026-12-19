-- booking stay edit anytime
ALTER TYPE public."BookingOperationEventType" ADD VALUE 'ESTIMATE_UPDATED';

ALTER TABLE public."BookingOperationEvent" ADD COLUMN "details" JSONB;
