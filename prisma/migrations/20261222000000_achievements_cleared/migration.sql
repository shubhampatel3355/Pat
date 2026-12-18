-- "Clear all" in the achievements pop-up, per person: achievements up to this moment stop showing for them. Achievement
-- records and targets are untouched. Only adds a column.
-- pm_app gets access through the default privileges set up in docs/DEPLOY.md step 4.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "achievements_cleared_at" TIMESTAMPTZ(3);

