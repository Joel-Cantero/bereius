CREATE TYPE public."BankMovementDirection" AS ENUM (
    'INCOME',
    'EXPENSE'
);

CREATE TYPE public."BankPaymentStage" AS ENUM (
    'PREPARED',
    'CONVERTED',
    'CONFIGURED',
    'APPROVED',
    'PAID',
    'RECONCILED',
    'SENT',
    'COMPLETED'
);

CREATE TYPE public."BankPaymentStatus" AS ENUM (
    'PENDING',
    'IN_FLIGHT',
    'FAILED',
    'UNKNOWN',
    'BLOCKED',
    'COMPLETED'
);

CREATE TYPE public."BankReconciliationStatus" AS ENUM (
    'PENDING',
    'CONFIRMED',
    'DISMISSED',
    'INVALIDATED'
);

CREATE TYPE public."BankSyncIncidentCode" AS ENUM (
    'PROVIDER_UNAUTHORIZED',
    'PROVIDER_NOT_FOUND',
    'PROVIDER_RATE_LIMITED',
    'PROVIDER_UNAVAILABLE',
    'PROVIDER_REQUEST_REJECTED',
    'RESPONSE_TOO_LARGE',
    'MALFORMED_PAGE',
    'MISSING_CURSOR',
    'REPEATED_CURSOR',
    'INVALID_MOVEMENT_ID',
    'ACCOUNT_MISMATCH',
    'INVALID_BOOKING_DATE',
    'INVALID_VALUE_DATE',
    'INVALID_AMOUNT',
    'ZERO_AMOUNT',
    'INVALID_CURRENCY',
    'DESCRIPTION_TOO_LONG',
    'CONFIRMED_MATCH_CHANGED'
);

CREATE TYPE public."BankSyncStatus" AS ENUM (
    'QUEUED',
    'RUNNING',
    'RETRYING',
    'SUCCEEDED',
    'PARTIAL',
    'FAILED'
);

CREATE TYPE public."BankSyncTrigger" AS ENUM (
    'SCHEDULED',
    'MANUAL',
    'EXPIRY'
);

CREATE TYPE public."BoardType" AS ENUM (
    'SELF_CATERING',
    'FULL_BOARD'
);

CREATE TYPE public."BookingAuditState" AS ENUM (
    'IN_REVIEW',
    'AWAITING_PAYMENT',
    'CONFIRMED',
    'INVOICED',
    'COMPLETED',
    'REJECTED',
    'EXPIRED',
    'CANCELLED'
);

CREATE TYPE public."BookingOperationEventType" AS ENUM (
    'QUOTE_REQUESTED',
    'ESTIMATE_CREATED',
    'ESTIMATE_REUSED',
    'ESTIMATE_APPROVED',
    'DELIVERY_STARTED',
    'DELIVERY_ACCEPTED',
    'DELIVERY_FAILED',
    'DELIVERY_UNKNOWN',
    'QUOTE_FAILED',
    'CUSTOMER_CHANGED'
);

CREATE TYPE public."BookingState" AS ENUM (
    'IN_REVIEW',
    'AWAITING_PAYMENT',
    'CONFIRMED',
    'INVOICED',
    'COMPLETED',
    'REJECTED',
    'CANCELLED'
);

CREATE TYPE public."CalendarBookingLinkAction" AS ENUM (
    'LINKED',
    'UNLINKED'
);

CREATE TYPE public."CustomerSyncMode" AS ENUM (
    'PREVIEW',
    'APPLY'
);

CREATE TYPE public."CustomerSyncStatus" AS ENUM (
    'RUNNING',
    'SUCCEEDED',
    'FAILED'
);

CREATE TYPE public."DocumentDeliveryStatus" AS ENUM (
    'PREPARED',
    'IN_FLIGHT',
    'ACCEPTED',
    'FAILED',
    'UNKNOWN'
);

CREATE TYPE public."DocumentIssuanceStatus" AS ENUM (
    'PREPARED',
    'IN_FLIGHT',
    'ISSUED',
    'FAILED',
    'BLOCKED',
    'UNKNOWN'
);

CREATE TYPE public."GoogleCalendarBookingEventStatus" AS ENUM (
    'PENDING',
    'CREATED',
    'DELETED'
);

CREATE TYPE public."HoldedDocumentType" AS ENUM (
    'ESTIMATE',
    'RESERVE_INVOICE',
    'FINAL_INVOICE'
);

CREATE TYPE public."IntegrationJobStatus" AS ENUM (
    'PENDING',
    'CLAIMED',
    'SUCCEEDED',
    'DEAD'
);

CREATE TYPE public."IntegrationProvider" AS ENUM (
    'HOLDED',
    'GRAVITY_FORMS',
    'BOOKING_MAIL',
    'CALENDAR_ICS',
    'WORDPRESS',
    'GOOGLE_CALENDAR'
);

CREATE TYPE public."UserRole" AS ENUM (
    'OPERATOR',
    'ADMINISTRATOR'
);

CREATE TYPE public."UserStatus" AS ENUM (
    'PENDING',
    'ACTIVE'
);

CREATE TYPE public."VerificationPurpose" AS ENUM (
    'LOGIN',
    'SIGNUP',
    'ACCOUNT_DELETION',
    'ACCOUNT_SECURITY',
    'ACCOUNT_DATA_EXPORT'
);

CREATE TABLE public."Account" (
    id text NOT NULL,
    "userId" text NOT NULL,
    type text NOT NULL,
    provider text NOT NULL,
    "providerAccountId" text NOT NULL,
    refresh_token text,
    access_token text,
    expires_at integer,
    token_type text,
    scope text,
    id_token text,
    session_state text
);

CREATE TABLE public."BankMovement" (
    id text NOT NULL,
    "accountId" text NOT NULL,
    "holdedMovementId" text NOT NULL,
    "bookingDate" date NOT NULL,
    "valueDate" date,
    narrative text,
    "amountMinor" bigint NOT NULL,
    currency text NOT NULL,
    "providerStatus" text,
    direction public."BankMovementDirection" NOT NULL,
    "firstSeenAt" timestamp(3) without time zone NOT NULL,
    "lastSeenAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "BankMovement_amount_nonzero_check" CHECK (("amountMinor" <> 0)),
    CONSTRAINT "BankMovement_currency_check" CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT "BankMovement_direction_sign_check" CHECK ((((direction = 'INCOME'::public."BankMovementDirection") AND ("amountMinor" > 0)) OR ((direction = 'EXPENSE'::public."BankMovementDirection") AND ("amountMinor" < 0)))),
    CONSTRAINT "BankMovement_id_check" CHECK (("holdedMovementId" ~ '^[0-9A-Fa-f]{24}$'::text))
);

CREATE TABLE public."BankPaymentOperation" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "movementId" text NOT NULL,
    "actorUserId" text NOT NULL,
    stage public."BankPaymentStage" DEFAULT 'PREPARED'::public."BankPaymentStage" NOT NULL,
    status public."BankPaymentStatus" DEFAULT 'PENDING'::public."BankPaymentStatus" NOT NULL,
    "amountCents" integer NOT NULL,
    "receivedAt" date NOT NULL,
    reference text,
    "contactId" text NOT NULL,
    "estimateId" text NOT NULL,
    "invoiceId" text,
    "collectionId" text,
    "lastFailureCode" text,
    "attemptedAt" timestamp(3) without time zone,
    "completedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "BankPaymentOperation_amount_check" CHECK (("amountCents" > 20000))
);

CREATE TABLE public."BankReconciliationProposal" (
    id text NOT NULL,
    "movementId" text NOT NULL,
    "bookingRequestId" text NOT NULL,
    status public."BankReconciliationStatus" DEFAULT 'PENDING'::public."BankReconciliationStatus" NOT NULL,
    "decidedById" text,
    "decidedAt" timestamp(3) without time zone,
    "invalidatedAt" timestamp(3) without time zone,
    "invalidationCode" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."BankSyncIncident" (
    id text NOT NULL,
    "runId" text NOT NULL,
    code public."BankSyncIncidentCode" NOT NULL,
    "pageNumber" integer NOT NULL,
    "itemIndex" integer,
    "holdedMovementId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT "BankSyncIncident_item_index_check" CHECK ((("itemIndex" IS NULL) OR ("itemIndex" >= 0))),
    CONSTRAINT "BankSyncIncident_movement_id_check" CHECK ((("holdedMovementId" IS NULL) OR ("holdedMovementId" ~ '^[0-9A-Fa-f]{24}$'::text))),
    CONSTRAINT "BankSyncIncident_page_number_check" CHECK (("pageNumber" >= 1))
);

CREATE TABLE public."BankSyncRun" (
    id text NOT NULL,
    "accountId" text NOT NULL,
    trigger public."BankSyncTrigger" NOT NULL,
    status public."BankSyncStatus" DEFAULT 'QUEUED'::public."BankSyncStatus" NOT NULL,
    "requestedById" text,
    "resumedFromRunId" text,
    "windowStartDate" date NOT NULL,
    "nextCursor" text,
    "lastProcessedMovementId" text,
    "pageCount" integer DEFAULT 0 NOT NULL,
    "itemCount" integer DEFAULT 0 NOT NULL,
    "insertedCount" integer DEFAULT 0 NOT NULL,
    "updatedCount" integer DEFAULT 0 NOT NULL,
    "unchangedCount" integer DEFAULT 0 NOT NULL,
    "incidentCount" integer DEFAULT 0 NOT NULL,
    "attemptCount" integer DEFAULT 0 NOT NULL,
    "nextAttemptAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "leaseToken" text,
    "leaseExpiresAt" timestamp(3) without time zone,
    "heartbeatAt" timestamp(3) without time zone,
    "failureCode" public."BankSyncIncidentCode",
    "startedAt" timestamp(3) without time zone,
    "exhaustedAt" timestamp(3) without time zone,
    "finishedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "BankSyncRun_counters_nonnegative_check" CHECK ((("pageCount" >= 0) AND ("itemCount" >= 0) AND ("insertedCount" >= 0) AND ("updatedCount" >= 0) AND ("unchangedCount" >= 0) AND ("incidentCount" >= 0) AND ("attemptCount" >= 0)))
);

CREATE TABLE public."BookingAuditEvent" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "actorUserId" text,
    "fromState" public."BookingAuditState",
    "toState" public."BookingAuditState" NOT NULL,
    reason text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."BookingOperationEvent" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "actorUserId" text,
    type public."BookingOperationEventType" NOT NULL,
    "failureCode" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."BookingRequest" (
    id text NOT NULL,
    "gravityEntryId" text NOT NULL,
    "customerId" text NOT NULL,
    state public."BookingState" DEFAULT 'IN_REVIEW'::public."BookingState" NOT NULL,
    "boardType" public."BoardType" NOT NULL,
    "startDate" date NOT NULL,
    "endDate" date NOT NULL,
    headcount integer NOT NULL,
    "billableUnits" integer,
    "unitPriceCents" integer,
    "advanceCents" integer,
    "depositCents" integer,
    "paymentDueAt" timestamp(3) without time zone,
    "submittedAt" timestamp(3) without time zone NOT NULL,
    "decidedAt" timestamp(3) without time zone,
    "decidedById" text,
    "decisionReason" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."CalendarBookingAuditEvent" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "actorUserId" text,
    action public."CalendarBookingLinkAction" NOT NULL,
    "eventTitle" text NOT NULL,
    "sourceKey" character varying(64) NOT NULL,
    "eventKey" character varying(64) NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."CalendarBookingLink" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "sourceKey" character varying(64) NOT NULL,
    "eventKey" character varying(64) NOT NULL,
    "eventUid" text NOT NULL,
    "occurrenceId" text NOT NULL,
    "eventTitle" text NOT NULL,
    "eventStart" text NOT NULL,
    "eventEnd" text NOT NULL,
    "allDay" boolean NOT NULL,
    "bookingStartDate" date NOT NULL,
    "bookingEndDate" date NOT NULL,
    "linkedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."Customer" (
    id text NOT NULL,
    "taxId" text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    phone text,
    "addressLine" text,
    city text,
    province text,
    "postalCode" text,
    country text,
    "holdedContactId" text,
    "negotiatedServiceId" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."CustomerAdminEvent" (
    id text NOT NULL,
    "actorId" text,
    operation text NOT NULL,
    "principalId" integer,
    "delegateId" integer,
    outcome text NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."CustomerSyncRun" (
    id text NOT NULL,
    mode public."CustomerSyncMode" NOT NULL,
    status public."CustomerSyncStatus" DEFAULT 'RUNNING'::public."CustomerSyncStatus" NOT NULL,
    "requestedById" text,
    "settingsVersion" text NOT NULL,
    "leaseToken" text NOT NULL,
    "leaseExpiresAt" timestamp(3) without time zone NOT NULL,
    results jsonb,
    "failureCode" text,
    "startedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "finishedAt" timestamp(3) without time zone
);

CREATE TABLE public."DataExportAuthorization" (
    "sessionId" text NOT NULL,
    "confirmedAt" timestamp(3) without time zone NOT NULL,
    "expiresAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."DocumentDelivery" (
    id text NOT NULL,
    "holdedDocumentId" text NOT NULL,
    status public."DocumentDeliveryStatus" DEFAULT 'PREPARED'::public."DocumentDeliveryStatus" NOT NULL,
    "toEmail" text NOT NULL,
    "ccEmails" jsonb NOT NULL,
    "attemptedAt" timestamp(3) without time zone,
    "acceptedAt" timestamp(3) without time zone,
    "outcomeUnknownAt" timestamp(3) without time zone,
    "lastFailureCode" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."DocumentIssuance" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    type public."HoldedDocumentType" NOT NULL,
    "holdedDocumentId" text,
    status public."DocumentIssuanceStatus" DEFAULT 'PREPARED'::public."DocumentIssuanceStatus" NOT NULL,
    "attemptedAt" timestamp(3) without time zone,
    "issuedAt" timestamp(3) without time zone,
    "blockedAt" timestamp(3) without time zone,
    "outcomeUnknownAt" timestamp(3) without time zone,
    "lastFailureCode" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."GoogleCalendarBookingEvent" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "calendarId" text NOT NULL,
    "eventId" character varying(1024) NOT NULL,
    status public."GoogleCalendarBookingEventStatus" DEFAULT 'PENDING'::public."GoogleCalendarBookingEventStatus" NOT NULL,
    "lastFailureCode" text,
    "syncedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."HoldedDocument" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    type public."HoldedDocumentType" NOT NULL,
    "holdedId" text NOT NULL,
    "documentNumber" text,
    "totalCents" integer,
    "issuedAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "sentAt" timestamp(3) without time zone
);

CREATE TABLE public."HoldedTreasuryAccount" (
    id text NOT NULL,
    "holdedAccountId" text NOT NULL,
    "displayName" text NOT NULL,
    currency text NOT NULL,
    "importStartDate" date NOT NULL,
    "retentionFloorDate" date,
    active boolean DEFAULT false NOT NULL,
    "configuredById" text,
    "nextScheduledAt" timestamp(3) without time zone NOT NULL,
    "lastAttemptAt" timestamp(3) without time zone,
    "lastSuccessfulAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    CONSTRAINT "HoldedTreasuryAccount_currency_check" CHECK ((currency ~ '^[A-Z]{3}$'::text)),
    CONSTRAINT "HoldedTreasuryAccount_id_check" CHECK (("holdedAccountId" ~ '^[0-9A-Fa-f]{24}$'::text))
);

CREATE TABLE public."IntakeCursor" (
    source text NOT NULL,
    "lastEntryId" text NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "lastEntryCreatedAt" timestamp(3) without time zone
);

CREATE TABLE public."IntegrationJob" (
    id text NOT NULL,
    kind text NOT NULL,
    "idempotencyKey" text NOT NULL,
    payload jsonb NOT NULL,
    status public."IntegrationJobStatus" DEFAULT 'PENDING'::public."IntegrationJobStatus" NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    "runAfter" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "claimedAt" timestamp(3) without time zone,
    "lastError" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."IntegrationSettings" (
    provider public."IntegrationProvider" NOT NULL,
    config jsonb NOT NULL,
    "secretCiphertext" bytea,
    "secretIv" bytea,
    "secretAuthTag" bytea,
    "verifiedAt" timestamp(3) without time zone,
    "updatedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."Payment" (
    id text NOT NULL,
    "bookingRequestId" text NOT NULL,
    "amountCents" integer NOT NULL,
    "receivedAt" timestamp(3) without time zone NOT NULL,
    reference text,
    "recordedById" text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "bankMovementId" text
);

CREATE TABLE public."PolicyAcceptance" (
    id text NOT NULL,
    "userId" text NOT NULL,
    "termsVersion" text NOT NULL,
    "privacyVersion" text NOT NULL,
    "acceptedAt" timestamp(3) without time zone NOT NULL,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public."RateLimitBucket" (
    key text NOT NULL,
    count integer NOT NULL,
    "resetAt" timestamp(3) without time zone NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL
);

CREATE TABLE public."Session" (
    id text NOT NULL,
    "sessionToken" text NOT NULL,
    "userId" text NOT NULL,
    expires timestamp(3) without time zone NOT NULL,
    "authenticatedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone
);

CREATE TABLE public."User" (
    id text NOT NULL,
    email text NOT NULL,
    name text,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "updatedAt" timestamp(3) without time zone NOT NULL,
    "emailVerified" timestamp(3) without time zone,
    image text,
    "normalizedEmail" text NOT NULL,
    status public."UserStatus" DEFAULT 'ACTIVE'::public."UserStatus" NOT NULL,
    role public."UserRole" DEFAULT 'OPERATOR'::public."UserRole" NOT NULL
);

CREATE TABLE public."VerificationToken" (
    identifier text NOT NULL,
    token text NOT NULL,
    expires timestamp(3) without time zone NOT NULL,
    purpose public."VerificationPurpose" DEFAULT 'LOGIN'::public."VerificationPurpose" NOT NULL,
    "proposedName" text,
    locale text,
    "termsVersion" text,
    "privacyVersion" text,
    "acceptedAt" timestamp(3) without time zone,
    "createdAt" timestamp(3) without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    "deliveredAt" timestamp(3) without time zone,
    "loginCodeAttempts" integer DEFAULT 0 NOT NULL,
    "loginCodeHash" text,
    CONSTRAINT "VerificationToken_signup_snapshot_check" CHECK ((((purpose = 'LOGIN'::public."VerificationPurpose") AND ("proposedName" IS NULL) AND (locale IS NULL) AND ("termsVersion" IS NULL) AND ("privacyVersion" IS NULL) AND ("acceptedAt" IS NULL) AND ("deliveredAt" IS NULL)) OR ((purpose = 'SIGNUP'::public."VerificationPurpose") AND ("proposedName" IS NOT NULL) AND (locale IS NOT NULL) AND (locale = ANY (ARRAY['en'::text, 'es'::text, 'ca'::text])) AND ("termsVersion" IS NOT NULL) AND ("privacyVersion" IS NOT NULL) AND ("acceptedAt" IS NOT NULL)) OR ((purpose = 'ACCOUNT_DELETION'::public."VerificationPurpose") AND ("proposedName" IS NULL) AND (locale IS NOT NULL) AND (locale = ANY (ARRAY['en'::text, 'es'::text, 'ca'::text])) AND ("termsVersion" IS NULL) AND ("privacyVersion" IS NULL) AND ("acceptedAt" IS NULL)) OR ((purpose = 'ACCOUNT_SECURITY'::public."VerificationPurpose") AND ("proposedName" IS NULL) AND (locale IS NOT NULL) AND (locale = ANY (ARRAY['en'::text, 'es'::text, 'ca'::text])) AND ("termsVersion" IS NULL) AND ("privacyVersion" IS NULL) AND ("acceptedAt" IS NULL)) OR ((purpose = 'ACCOUNT_DATA_EXPORT'::public."VerificationPurpose") AND ("proposedName" IS NULL) AND (locale IS NOT NULL) AND (locale = ANY (ARRAY['en'::text, 'es'::text, 'ca'::text])) AND ("termsVersion" IS NULL) AND ("privacyVersion" IS NULL) AND ("acceptedAt" IS NULL))))
);

ALTER TABLE ONLY public."Account"
    ADD CONSTRAINT "Account_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BankMovement"
    ADD CONSTRAINT "BankMovement_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BankPaymentOperation"
    ADD CONSTRAINT "BankPaymentOperation_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BankReconciliationProposal"
    ADD CONSTRAINT "BankReconciliationProposal_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BankSyncIncident"
    ADD CONSTRAINT "BankSyncIncident_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BankSyncRun"
    ADD CONSTRAINT "BankSyncRun_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BookingAuditEvent"
    ADD CONSTRAINT "BookingAuditEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BookingOperationEvent"
    ADD CONSTRAINT "BookingOperationEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."BookingRequest"
    ADD CONSTRAINT "BookingRequest_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CalendarBookingAuditEvent"
    ADD CONSTRAINT "CalendarBookingAuditEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CalendarBookingLink"
    ADD CONSTRAINT "CalendarBookingLink_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CustomerAdminEvent"
    ADD CONSTRAINT "CustomerAdminEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."CustomerSyncRun"
    ADD CONSTRAINT "CustomerSyncRun_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."Customer"
    ADD CONSTRAINT "Customer_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."DataExportAuthorization"
    ADD CONSTRAINT "DataExportAuthorization_pkey" PRIMARY KEY ("sessionId");

ALTER TABLE ONLY public."DocumentDelivery"
    ADD CONSTRAINT "DocumentDelivery_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."DocumentIssuance"
    ADD CONSTRAINT "DocumentIssuance_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."GoogleCalendarBookingEvent"
    ADD CONSTRAINT "GoogleCalendarBookingEvent_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."HoldedDocument"
    ADD CONSTRAINT "HoldedDocument_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."HoldedTreasuryAccount"
    ADD CONSTRAINT "HoldedTreasuryAccount_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."IntakeCursor"
    ADD CONSTRAINT "IntakeCursor_pkey" PRIMARY KEY (source);

ALTER TABLE ONLY public."IntegrationJob"
    ADD CONSTRAINT "IntegrationJob_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."IntegrationSettings"
    ADD CONSTRAINT "IntegrationSettings_pkey" PRIMARY KEY (provider);

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."PolicyAcceptance"
    ADD CONSTRAINT "PolicyAcceptance_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."RateLimitBucket"
    ADD CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY (key);

ALTER TABLE ONLY public."Session"
    ADD CONSTRAINT "Session_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."User"
    ADD CONSTRAINT "User_pkey" PRIMARY KEY (id);

CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON public."Account" USING btree (provider, "providerAccountId");

CREATE INDEX "BankMovement_accountId_bookingDate_idx" ON public."BankMovement" USING btree ("accountId", "bookingDate" DESC);

CREATE UNIQUE INDEX "BankMovement_accountId_holdedMovementId_key" ON public."BankMovement" USING btree ("accountId", "holdedMovementId");

CREATE INDEX "BankMovement_bookingDate_holdedMovementId_idx" ON public."BankMovement" USING btree ("bookingDate" DESC, "holdedMovementId");

CREATE INDEX "BankMovement_currency_bookingDate_idx" ON public."BankMovement" USING btree (currency, "bookingDate" DESC);

CREATE INDEX "BankMovement_direction_bookingDate_idx" ON public."BankMovement" USING btree (direction, "bookingDate" DESC);

CREATE UNIQUE INDEX "BankPaymentOperation_bookingRequestId_key" ON public."BankPaymentOperation" USING btree ("bookingRequestId");

CREATE UNIQUE INDEX "BankPaymentOperation_invoiceId_key" ON public."BankPaymentOperation" USING btree ("invoiceId");

CREATE UNIQUE INDEX "BankPaymentOperation_movementId_key" ON public."BankPaymentOperation" USING btree ("movementId");

CREATE INDEX "BankPaymentOperation_status_updatedAt_idx" ON public."BankPaymentOperation" USING btree (status, "updatedAt");

CREATE INDEX "BankReconciliationProposal_bookingRequestId_status_idx" ON public."BankReconciliationProposal" USING btree ("bookingRequestId", status);

CREATE UNIQUE INDEX "BankReconciliationProposal_movementId_bookingRequestId_key" ON public."BankReconciliationProposal" USING btree ("movementId", "bookingRequestId");

CREATE INDEX "BankReconciliationProposal_status_createdAt_idx" ON public."BankReconciliationProposal" USING btree (status, "createdAt" DESC);

CREATE INDEX "BankSyncIncident_runId_createdAt_idx" ON public."BankSyncIncident" USING btree ("runId", "createdAt");

CREATE INDEX "BankSyncRun_accountId_createdAt_idx" ON public."BankSyncRun" USING btree ("accountId", "createdAt" DESC);

CREATE UNIQUE INDEX "BankSyncRun_one_nonterminal_per_account_idx" ON public."BankSyncRun" USING btree ("accountId") WHERE (status = ANY (ARRAY['QUEUED'::public."BankSyncStatus", 'RUNNING'::public."BankSyncStatus", 'RETRYING'::public."BankSyncStatus"]));

CREATE INDEX "BankSyncRun_status_nextAttemptAt_idx" ON public."BankSyncRun" USING btree (status, "nextAttemptAt");

CREATE INDEX "BookingAuditEvent_bookingRequestId_createdAt_idx" ON public."BookingAuditEvent" USING btree ("bookingRequestId", "createdAt");

CREATE INDEX "BookingOperationEvent_bookingRequestId_createdAt_idx" ON public."BookingOperationEvent" USING btree ("bookingRequestId", "createdAt");

CREATE INDEX "BookingRequest_customerId_idx" ON public."BookingRequest" USING btree ("customerId");

CREATE UNIQUE INDEX "BookingRequest_gravityEntryId_submittedAt_key" ON public."BookingRequest" USING btree ("gravityEntryId", "submittedAt");

CREATE INDEX "BookingRequest_state_createdAt_idx" ON public."BookingRequest" USING btree (state, "createdAt");

CREATE INDEX "CalendarBookingAuditEvent_bookingRequestId_createdAt_idx" ON public."CalendarBookingAuditEvent" USING btree ("bookingRequestId", "createdAt");

CREATE UNIQUE INDEX "CalendarBookingLink_bookingRequestId_key" ON public."CalendarBookingLink" USING btree ("bookingRequestId");

CREATE UNIQUE INDEX "CalendarBookingLink_sourceKey_eventKey_key" ON public."CalendarBookingLink" USING btree ("sourceKey", "eventKey");

CREATE INDEX "CustomerAdminEvent_createdAt_idx" ON public."CustomerAdminEvent" USING btree ("createdAt");

CREATE UNIQUE INDEX "CustomerSyncRun_leaseToken_key" ON public."CustomerSyncRun" USING btree ("leaseToken");

CREATE INDEX "CustomerSyncRun_startedAt_idx" ON public."CustomerSyncRun" USING btree ("startedAt");

CREATE INDEX "CustomerSyncRun_status_leaseExpiresAt_idx" ON public."CustomerSyncRun" USING btree (status, "leaseExpiresAt");

CREATE UNIQUE INDEX "Customer_taxId_key" ON public."Customer" USING btree ("taxId");

CREATE INDEX "DataExportAuthorization_expiresAt_idx" ON public."DataExportAuthorization" USING btree ("expiresAt");

CREATE UNIQUE INDEX "DocumentDelivery_holdedDocumentId_key" ON public."DocumentDelivery" USING btree ("holdedDocumentId");

CREATE INDEX "DocumentDelivery_status_updatedAt_idx" ON public."DocumentDelivery" USING btree (status, "updatedAt");

CREATE UNIQUE INDEX "DocumentIssuance_bookingRequestId_type_key" ON public."DocumentIssuance" USING btree ("bookingRequestId", type);

CREATE UNIQUE INDEX "DocumentIssuance_holdedDocumentId_key" ON public."DocumentIssuance" USING btree ("holdedDocumentId");

CREATE INDEX "DocumentIssuance_status_updatedAt_idx" ON public."DocumentIssuance" USING btree (status, "updatedAt");

CREATE UNIQUE INDEX "GoogleCalendarBookingEvent_bookingRequestId_key" ON public."GoogleCalendarBookingEvent" USING btree ("bookingRequestId");

CREATE UNIQUE INDEX "GoogleCalendarBookingEvent_calendarId_eventId_key" ON public."GoogleCalendarBookingEvent" USING btree ("calendarId", "eventId");

CREATE UNIQUE INDEX "HoldedDocument_bookingRequestId_type_key" ON public."HoldedDocument" USING btree ("bookingRequestId", type);

CREATE INDEX "HoldedTreasuryAccount_active_nextScheduledAt_idx" ON public."HoldedTreasuryAccount" USING btree (active, "nextScheduledAt");

CREATE UNIQUE INDEX "HoldedTreasuryAccount_holdedAccountId_key" ON public."HoldedTreasuryAccount" USING btree ("holdedAccountId");

CREATE UNIQUE INDEX "HoldedTreasuryAccount_one_active_idx" ON public."HoldedTreasuryAccount" USING btree (active) WHERE (active = true);

CREATE UNIQUE INDEX "IntegrationJob_idempotencyKey_key" ON public."IntegrationJob" USING btree ("idempotencyKey");

CREATE INDEX "IntegrationJob_status_runAfter_idx" ON public."IntegrationJob" USING btree (status, "runAfter");

CREATE UNIQUE INDEX "Payment_bankMovementId_key" ON public."Payment" USING btree ("bankMovementId");

CREATE INDEX "Payment_bookingRequestId_idx" ON public."Payment" USING btree ("bookingRequestId");

CREATE UNIQUE INDEX "PolicyAcceptance_userId_key" ON public."PolicyAcceptance" USING btree ("userId");

CREATE INDEX "RateLimitBucket_resetAt_idx" ON public."RateLimitBucket" USING btree ("resetAt");

CREATE UNIQUE INDEX "Session_sessionToken_key" ON public."Session" USING btree ("sessionToken");

CREATE INDEX "Session_userId_expires_idx" ON public."Session" USING btree ("userId", expires);

CREATE UNIQUE INDEX "User_email_key" ON public."User" USING btree (email);

CREATE UNIQUE INDEX "User_normalizedEmail_key" ON public."User" USING btree ("normalizedEmail");

CREATE INDEX "VerificationToken_identifier_purpose_expires_idx" ON public."VerificationToken" USING btree (identifier, purpose, expires);

CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON public."VerificationToken" USING btree (identifier, token);

CREATE UNIQUE INDEX "VerificationToken_signup_identifier_key" ON public."VerificationToken" USING btree (identifier) WHERE (purpose = 'SIGNUP'::public."VerificationPurpose");

CREATE UNIQUE INDEX "VerificationToken_token_key" ON public."VerificationToken" USING btree (token);

ALTER TABLE ONLY public."Account"
    ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."BankMovement"
    ADD CONSTRAINT "BankMovement_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES public."HoldedTreasuryAccount"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BankPaymentOperation"
    ADD CONSTRAINT "BankPaymentOperation_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BankPaymentOperation"
    ADD CONSTRAINT "BankPaymentOperation_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES public."BankMovement"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BankReconciliationProposal"
    ADD CONSTRAINT "BankReconciliationProposal_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BankReconciliationProposal"
    ADD CONSTRAINT "BankReconciliationProposal_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."BankReconciliationProposal"
    ADD CONSTRAINT "BankReconciliationProposal_movementId_fkey" FOREIGN KEY ("movementId") REFERENCES public."BankMovement"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BankSyncIncident"
    ADD CONSTRAINT "BankSyncIncident_runId_fkey" FOREIGN KEY ("runId") REFERENCES public."BankSyncRun"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."BankSyncRun"
    ADD CONSTRAINT "BankSyncRun_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES public."HoldedTreasuryAccount"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BankSyncRun"
    ADD CONSTRAINT "BankSyncRun_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."BankSyncRun"
    ADD CONSTRAINT "BankSyncRun_resumedFromRunId_fkey" FOREIGN KEY ("resumedFromRunId") REFERENCES public."BankSyncRun"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."BookingAuditEvent"
    ADD CONSTRAINT "BookingAuditEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."BookingAuditEvent"
    ADD CONSTRAINT "BookingAuditEvent_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."BookingOperationEvent"
    ADD CONSTRAINT "BookingOperationEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."BookingOperationEvent"
    ADD CONSTRAINT "BookingOperationEvent_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."BookingRequest"
    ADD CONSTRAINT "BookingRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES public."Customer"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."BookingRequest"
    ADD CONSTRAINT "BookingRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."CalendarBookingAuditEvent"
    ADD CONSTRAINT "CalendarBookingAuditEvent_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."CalendarBookingAuditEvent"
    ADD CONSTRAINT "CalendarBookingAuditEvent_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."CalendarBookingLink"
    ADD CONSTRAINT "CalendarBookingLink_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."CalendarBookingLink"
    ADD CONSTRAINT "CalendarBookingLink_linkedById_fkey" FOREIGN KEY ("linkedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."CustomerAdminEvent"
    ADD CONSTRAINT "CustomerAdminEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."CustomerSyncRun"
    ADD CONSTRAINT "CustomerSyncRun_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."DataExportAuthorization"
    ADD CONSTRAINT "DataExportAuthorization_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES public."Session"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."DocumentDelivery"
    ADD CONSTRAINT "DocumentDelivery_holdedDocumentId_fkey" FOREIGN KEY ("holdedDocumentId") REFERENCES public."HoldedDocument"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."DocumentIssuance"
    ADD CONSTRAINT "DocumentIssuance_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."DocumentIssuance"
    ADD CONSTRAINT "DocumentIssuance_holdedDocumentId_fkey" FOREIGN KEY ("holdedDocumentId") REFERENCES public."HoldedDocument"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."GoogleCalendarBookingEvent"
    ADD CONSTRAINT "GoogleCalendarBookingEvent_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."HoldedDocument"
    ADD CONSTRAINT "HoldedDocument_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."HoldedTreasuryAccount"
    ADD CONSTRAINT "HoldedTreasuryAccount_configuredById_fkey" FOREIGN KEY ("configuredById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."IntegrationSettings"
    ADD CONSTRAINT "IntegrationSettings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_bankMovementId_fkey" FOREIGN KEY ("bankMovementId") REFERENCES public."BankMovement"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_bookingRequestId_fkey" FOREIGN KEY ("bookingRequestId") REFERENCES public."BookingRequest"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."Payment"
    ADD CONSTRAINT "Payment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public."PolicyAcceptance"
    ADD CONSTRAINT "PolicyAcceptance_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE ONLY public."Session"
    ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE public."Account" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."Account" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."Account" TO amplify_admin; CREATE POLICY server_only ON public."Account" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BankMovement" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BankMovement" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BankMovement" TO amplify_admin; CREATE POLICY server_only ON public."BankMovement" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BankPaymentOperation" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BankPaymentOperation" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BankPaymentOperation" TO amplify_admin; CREATE POLICY server_only ON public."BankPaymentOperation" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BankReconciliationProposal" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BankReconciliationProposal" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BankReconciliationProposal" TO amplify_admin; CREATE POLICY server_only ON public."BankReconciliationProposal" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BankSyncIncident" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BankSyncIncident" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BankSyncIncident" TO amplify_admin; CREATE POLICY server_only ON public."BankSyncIncident" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BankSyncRun" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BankSyncRun" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BankSyncRun" TO amplify_admin; CREATE POLICY server_only ON public."BankSyncRun" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BookingAuditEvent" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BookingAuditEvent" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BookingAuditEvent" TO amplify_admin; CREATE POLICY server_only ON public."BookingAuditEvent" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BookingOperationEvent" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BookingOperationEvent" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BookingOperationEvent" TO amplify_admin; CREATE POLICY server_only ON public."BookingOperationEvent" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."BookingRequest" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."BookingRequest" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."BookingRequest" TO amplify_admin; CREATE POLICY server_only ON public."BookingRequest" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."CalendarBookingAuditEvent" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."CalendarBookingAuditEvent" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."CalendarBookingAuditEvent" TO amplify_admin; CREATE POLICY server_only ON public."CalendarBookingAuditEvent" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."CalendarBookingLink" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."CalendarBookingLink" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."CalendarBookingLink" TO amplify_admin; CREATE POLICY server_only ON public."CalendarBookingLink" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."Customer" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."Customer" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."Customer" TO amplify_admin; CREATE POLICY server_only ON public."Customer" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."CustomerAdminEvent" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."CustomerAdminEvent" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."CustomerAdminEvent" TO amplify_admin; CREATE POLICY server_only ON public."CustomerAdminEvent" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."CustomerSyncRun" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."CustomerSyncRun" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."CustomerSyncRun" TO amplify_admin; CREATE POLICY server_only ON public."CustomerSyncRun" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."DataExportAuthorization" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."DataExportAuthorization" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."DataExportAuthorization" TO amplify_admin; CREATE POLICY server_only ON public."DataExportAuthorization" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."DocumentDelivery" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."DocumentDelivery" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."DocumentDelivery" TO amplify_admin; CREATE POLICY server_only ON public."DocumentDelivery" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."DocumentIssuance" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."DocumentIssuance" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."DocumentIssuance" TO amplify_admin; CREATE POLICY server_only ON public."DocumentIssuance" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."GoogleCalendarBookingEvent" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."GoogleCalendarBookingEvent" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."GoogleCalendarBookingEvent" TO amplify_admin; CREATE POLICY server_only ON public."GoogleCalendarBookingEvent" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."HoldedDocument" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."HoldedDocument" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."HoldedDocument" TO amplify_admin; CREATE POLICY server_only ON public."HoldedDocument" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."HoldedTreasuryAccount" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."HoldedTreasuryAccount" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."HoldedTreasuryAccount" TO amplify_admin; CREATE POLICY server_only ON public."HoldedTreasuryAccount" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."IntakeCursor" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."IntakeCursor" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."IntakeCursor" TO amplify_admin; CREATE POLICY server_only ON public."IntakeCursor" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."IntegrationJob" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."IntegrationJob" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."IntegrationJob" TO amplify_admin; CREATE POLICY server_only ON public."IntegrationJob" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."IntegrationSettings" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."IntegrationSettings" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."IntegrationSettings" TO amplify_admin; CREATE POLICY server_only ON public."IntegrationSettings" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."Payment" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."Payment" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."Payment" TO amplify_admin; CREATE POLICY server_only ON public."Payment" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."PolicyAcceptance" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."PolicyAcceptance" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."PolicyAcceptance" TO amplify_admin; CREATE POLICY server_only ON public."PolicyAcceptance" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."RateLimitBucket" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."RateLimitBucket" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."RateLimitBucket" TO amplify_admin; CREATE POLICY server_only ON public."RateLimitBucket" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."Session" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."Session" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."Session" TO amplify_admin; CREATE POLICY server_only ON public."Session" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."User" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."User" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."User" TO amplify_admin; CREATE POLICY server_only ON public."User" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
ALTER TABLE public."VerificationToken" ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public."VerificationToken" FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT, UPDATE, DELETE ON public."VerificationToken" TO amplify_admin; CREATE POLICY server_only ON public."VerificationToken" TO amplify_admin USING (current_user = 'amplify_admin') WITH CHECK (current_user = 'amplify_admin');
