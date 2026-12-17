-- Where each TallyPrime report stands (the payroll, the group and ledger lists, each month of the Day Book), so the sync
-- program is asked only for what's due and an interrupted backfill carries on where it stopped. Nothing existing changes.
-- pm_app gets access through the default privileges set up in docs/DEPLOY.md step 4.

-- CreateTable
CREATE TABLE "tally_sync_reports" (
    "key" TEXT NOT NULL,
    "last_attempt_at" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "retry_at" TIMESTAMPTZ(3),
    "requested_at" TIMESTAMPTZ(3),
    "hash" TEXT,
    "records" INTEGER,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tally_sync_reports_pkey" PRIMARY KEY ("key")
);
