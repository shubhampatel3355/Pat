-- TallyPrime books for the Finance page: Tally's ledgers (what each counts as, and its balance today) and its Day Book.
-- pm_app gets access through the default privileges set up in docs/DEPLOY.md step 4.

-- CreateEnum
CREATE TYPE "TallyLedgerKind" AS ENUM ('REVENUE', 'OTHER_INCOME', 'EXPENSE', 'DEBTOR', 'CASH', 'OTHER');

-- CreateTable
CREATE TABLE "tally_ledgers" (
    "name" TEXT NOT NULL,
    "parent" TEXT NOT NULL,
    "kind" "TallyLedgerKind" NOT NULL,
    "payroll" BOOLEAN NOT NULL DEFAULT false,
    "balance_paise" BIGINT NOT NULL,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tally_ledgers_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "tally_vouchers" (
    "id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "month" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "number" TEXT,
    "party" TEXT,
    "narration" TEXT,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tally_vouchers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tally_voucher_lines" (
    "id" UUID NOT NULL,
    "voucher_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "ledger" TEXT NOT NULL,
    "amount_paise" BIGINT NOT NULL,

    CONSTRAINT "tally_voucher_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tally_vouchers_month_idx" ON "tally_vouchers"("month");

-- CreateIndex
CREATE INDEX "tally_vouchers_date_idx" ON "tally_vouchers"("date");

-- CreateIndex
CREATE INDEX "tally_voucher_lines_voucher_id_idx" ON "tally_voucher_lines"("voucher_id");

-- CreateIndex
CREATE INDEX "tally_voucher_lines_date_idx" ON "tally_voucher_lines"("date");

-- AddForeignKey
ALTER TABLE "tally_voucher_lines" ADD CONSTRAINT "tally_voucher_lines_voucher_id_fkey" FOREIGN KEY ("voucher_id") REFERENCES "tally_vouchers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
