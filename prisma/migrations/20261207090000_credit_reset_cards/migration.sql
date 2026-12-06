ALTER TABLE "credit_accounts" ADD COLUMN "agent_credit_reset_cards_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "credit_reset_cards" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" VARCHAR(64) NOT NULL,
    "grant_key" VARCHAR(160) NOT NULL,
    "grant_index" INTEGER NOT NULL,
    "granted_by_admin_id" VARCHAR(64) NOT NULL,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "use_key" VARCHAR(160),
    "used_plan" "MembershipPlan",
    "used_resets_at" TIMESTAMP(3),
    "used_window_id" VARCHAR(64),
    "previous_window_id" VARCHAR(64),

    CONSTRAINT "credit_reset_cards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_reset_cards_owner_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "credit_reset_cards_grant_check" CHECK ("grant_index" >= 0 AND "expires_at" > "granted_at"),
    CONSTRAINT "credit_reset_cards_use_check" CHECK (
      ("used_at" IS NULL AND "use_key" IS NULL AND "used_plan" IS NULL AND "used_resets_at" IS NULL AND "used_window_id" IS NULL AND "previous_window_id" IS NULL)
      OR ("used_at" IS NOT NULL AND "used_at" >= "granted_at" AND "used_at" < "expires_at" AND
        "use_key" IS NOT NULL AND "used_plan" IS NOT NULL AND "used_resets_at" IS NOT NULL AND
        "used_resets_at" > "used_at" AND "used_window_id" IS NOT NULL)
    )
);
CREATE UNIQUE INDEX "credit_reset_cards_grant_key" ON "credit_reset_cards" ("user_id", "grant_key", "grant_index");
CREATE UNIQUE INDEX "credit_reset_cards_use_key" ON "credit_reset_cards" ("user_id", "use_key");
CREATE INDEX "credit_reset_cards_available_idx" ON "credit_reset_cards" ("user_id", "used_at", "expires_at", "granted_at", "id");
CREATE INDEX "credit_reset_cards_history_idx" ON "credit_reset_cards" ("user_id", "granted_at", "id");
