-- Enable own-invoice viewing and raising for employees when not manually overridden by an owner in Settings.
INSERT INTO "permissions" ("role", "key", "allowed", "updated_at")
VALUES
  ('EMPLOYEE'::"Role", 'invoices.view', true, CURRENT_TIMESTAMP),
  ('EMPLOYEE'::"Role", 'invoices.create', true, CURRENT_TIMESTAMP),
  ('EMPLOYEE'::"Role", 'invoices.view_all', false, CURRENT_TIMESTAMP),
  ('ADMIN'::"Role", 'invoices.view_all', true, CURRENT_TIMESTAMP)
ON CONFLICT ("role", "key") DO UPDATE
SET "allowed" = EXCLUDED."allowed",
    "updated_at" = CURRENT_TIMESTAMP
WHERE "permissions"."updated_by_id" IS NULL;
