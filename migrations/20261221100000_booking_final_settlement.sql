-- booking final settlement
ALTER TYPE public."BookingAuditState" ADD VALUE 'REVIEWING_STAY';
ALTER TYPE public."BookingAuditState" ADD VALUE 'AWAITING_FINAL_PAYMENT';

ALTER TYPE public."BookingOperationEventType" ADD VALUE 'STAY_REVIEWED';

ALTER TABLE public."BookingRequest"
  ADD COLUMN "depositCredited" BOOLEAN,
  ADD COLUMN "finalBalanceCents" INTEGER,
  ADD COLUMN "finalHeadcount" INTEGER,
  ADD COLUMN "finalStayTotalCents" INTEGER;

CREATE TABLE public."FinalPaymentOperation" (
    "id" TEXT NOT NULL,
    "bookingRequestId" TEXT NOT NULL,
    "movementId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "stage" public."BankPaymentStage" NOT NULL DEFAULT 'PREPARED',
    "status" public."BankPaymentStatus" NOT NULL DEFAULT 'PENDING',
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

CREATE UNIQUE INDEX "FinalPaymentOperation_bookingRequestId_key" ON public."FinalPaymentOperation"("bookingRequestId");
CREATE UNIQUE INDEX "FinalPaymentOperation_movementId_key" ON public."FinalPaymentOperation"("movementId");
CREATE UNIQUE INDEX "FinalPaymentOperation_invoiceId_key" ON public."FinalPaymentOperation"("invoiceId");
CREATE INDEX "FinalPaymentOperation_status_updatedAt_idx" ON public."FinalPaymentOperation"("status", "updatedAt");

ALTER TABLE public."FinalPaymentOperation" ADD CONSTRAINT "FinalPaymentOperation_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public."FinalPaymentOperation" ADD CONSTRAINT "FinalPaymentOperation_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES public."BankMovement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE public."FinalPaymentOperation" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."FinalPaymentOperation" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."FinalPaymentOperation" TO amplify_admin; CREATE POLICY server_only ON public."FinalPaymentOperation" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
