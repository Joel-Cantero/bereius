-- AlterEnum
ALTER TYPE "BookingAuditState" ADD VALUE 'REVIEWING_STAY';
ALTER TYPE "BookingAuditState" ADD VALUE 'AWAITING_FINAL_PAYMENT';

-- AlterEnum
ALTER TYPE "BookingOperationEventType" ADD VALUE 'STAY_REVIEWED';

-- AlterTable
ALTER TABLE "BookingRequest" ADD COLUMN     "depositCredited" BOOLEAN,
ADD COLUMN     "finalBalanceCents" INTEGER,
ADD COLUMN     "finalHeadcount" INTEGER,
ADD COLUMN     "finalStayTotalCents" INTEGER;

-- CreateTable
CREATE TABLE "FinalPaymentOperation" (
    "id" TEXT NOT NULL,
    "bookingRequestId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "stage" "BankPaymentStage" NOT NULL DEFAULT 'PREPARED',
    "status" "BankPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amountCents" INTEGER NOT NULL,
    "receivedAt" DATE NOT NULL,
    "reference" TEXT,
    "contactId" TEXT NOT NULL,
    "estimateId" TEXT NOT NULL,
    "invoiceId" TEXT,
    "collectionId" TEXT,
    "lastFailureCode" TEXT,
    "attemptedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinalPaymentOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinalPaymentOperation_bookingRequestId_key" ON "FinalPaymentOperation"("bookingRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "FinalPaymentOperation_movementId_key" ON "FinalPaymentOperation"("movementId");

-- CreateIndex
CREATE UNIQUE INDEX "FinalPaymentOperation_invoiceId_key" ON "FinalPaymentOperation"("invoiceId");

-- CreateIndex
CREATE INDEX "FinalPaymentOperation_status_updatedAt_idx" ON "FinalPaymentOperation"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "FinalPaymentOperation" ADD CONSTRAINT "FinalPaymentOperation_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES "BookingRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinalPaymentOperation" ADD CONSTRAINT "FinalPaymentOperation_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES "BankMovement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
