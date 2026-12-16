-- TallyPrime payroll: employees as Tally names them (linked to app users) and each month's pay copied from Tally.
-- pm_app gets access through the default privileges set up in docs/DEPLOY.md step 4.

-- CreateTable
CREATE TABLE "tally_employees" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "user_id" UUID,
    "linked_manually" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tally_employees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tally_payslips" (
    "id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "employee_id" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "gross_paise" BIGINT NOT NULL,
    "deductions_paise" BIGINT NOT NULL,
    "net_paise" BIGINT NOT NULL,
    "vouchers" TEXT[],
    "synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "tally_payslips_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tally_employees_name_key" ON "tally_employees"("name");

-- CreateIndex
CREATE UNIQUE INDEX "tally_employees_user_id_key" ON "tally_employees"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "tally_payslips_period_employee_id_key" ON "tally_payslips"("period", "employee_id");

-- AddForeignKey
ALTER TABLE "tally_employees" ADD CONSTRAINT "tally_employees_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tally_payslips" ADD CONSTRAINT "tally_payslips_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "tally_employees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

