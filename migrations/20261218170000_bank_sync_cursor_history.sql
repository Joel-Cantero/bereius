ALTER TABLE public."BankSyncRun"
  ADD COLUMN "seenCursors" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
