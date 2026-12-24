-- Additive only. Existing amounts, rent periods and receipt numbers stay intact.
BEGIN;
ALTER TABLE "payments"
  ADD COLUMN "voided_at" TIMESTAMPTZ,
  ADD COLUMN "quick_entry" BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE "payment_changes" (
  "id" UUID PRIMARY KEY,
  "account_id" UUID NOT NULL,
  "payment_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "before" JSONB NOT NULL,
  "after" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "payment_changes_account_id_created_at_idx" ON "payment_changes" ("account_id", "created_at");
-- Only the server database role should access this table. No public API policies.
ALTER TABLE "payment_changes" ENABLE ROW LEVEL SECURITY;
COMMIT;
