-- AlterEnum
ALTER TYPE "BookingOperationEventType" ADD VALUE 'ESTIMATE_UPDATED';

-- AlterTable
ALTER TABLE "BookingOperationEvent" ADD COLUMN "details" JSONB;
