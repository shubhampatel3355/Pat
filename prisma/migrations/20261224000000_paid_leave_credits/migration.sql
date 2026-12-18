-- Employees can cancel a request while it's pending, or approved leave before it begins. Cancelled leave is never
-- deducted.
ALTER TYPE "LeaveStatus" ADD VALUE 'CANCELLED';

-- Paid Leave credits: one row per person, leave type and month ("YYYY-MM"), written by the nightly leave-credit job
-- (and caught up whenever leave is shown). The unique key means a month is never credited twice. A year's balance
-- counts only that year's rows, so unused days lapse on 31 December; the rows stay as history.
CREATE TABLE "leave_credits" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "month" CHAR(7) NOT NULL,
    "days" DECIMAL(5,1) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_credits_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "leave_credits_month_idx" ON "leave_credits"("month");

CREATE UNIQUE INDEX "leave_credits_user_id_type_id_month_key" ON "leave_credits"("user_id", "type_id", "month");

ALTER TABLE "leave_credits" ADD CONSTRAINT "leave_credits_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "leave_credits" ADD CONSTRAINT "leave_credits_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "leave_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The built-in Paid Leave, for everyone: 1 day credited each month, unused days carry to the next month, 12 a year
-- at most, and they lapse on 31 December. Its rules are fixed (code PAID). A leave type someone already added under
-- that name becomes the built-in one, with its requests.
UPDATE "leave_types"
SET "code" = 'PAID', "annual_quota" = 12, "monthly_credit" = 1, "carry_forward" = false, "paid" = true, "gender" = NULL, "updated_at" = CURRENT_TIMESTAMP
WHERE "code" IS NULL AND lower("name") = 'paid leave' AND NOT EXISTS (SELECT 1 FROM "leave_types" WHERE "code" = 'PAID');

INSERT INTO "leave_types" ("id", "code", "name", "annual_quota", "monthly_credit", "carry_forward", "paid", "gender", "color", "active", "updated_at")
VALUES (gen_random_uuid(), 'PAID', 'Paid Leave', 12, 1, false, true, NULL, '#2F6DB5', true, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
