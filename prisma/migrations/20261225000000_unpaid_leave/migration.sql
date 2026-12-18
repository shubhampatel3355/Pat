-- The built-in Unpaid Leave, for everyone (company leave policy): up to 20 days a year, all available from 1 January,
-- each approved by management; unused days lapse on 31 December. Its rules are fixed (code UNPAID). A leave type
-- someone already added under that name becomes the built-in one, with its requests.
UPDATE "leave_types"
SET "code" = 'UNPAID', "annual_quota" = 20, "monthly_credit" = 20, "carry_forward" = false, "paid" = false, "gender" = NULL, "updated_at" = CURRENT_TIMESTAMP
WHERE "code" IS NULL AND lower("name") = 'unpaid leave' AND NOT EXISTS (SELECT 1 FROM "leave_types" WHERE "code" = 'UNPAID');

INSERT INTO "leave_types" ("id", "code", "name", "annual_quota", "monthly_credit", "carry_forward", "paid", "gender", "color", "active", "updated_at")
VALUES (gen_random_uuid(), 'UNPAID', 'Unpaid Leave', 20, 20, false, false, NULL, '#A8641B', true, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
