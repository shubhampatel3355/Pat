-- Leave types can be turned off and on again: a type that's off takes no new requests, and keeps its history,
-- balances and pending requests. Every existing type stays on.
ALTER TABLE "leave_types" ADD COLUMN "active" BOOLEAN NOT NULL DEFAULT true;
