CREATE TYPE "MembershipPlan" AS ENUM ('free', 'plus', 'pro69', 'pro149', 'pro299', 'ultra');
CREATE TYPE "BillingPaymentChannel" AS ENUM ('wechat', 'alipay');
CREATE TYPE "BillingPaymentStatus" AS ENUM ('paid', 'refunded');

ALTER TABLE "credit_system_settings" ADD COLUMN "formal_membership_at" TIMESTAMP(3);
ALTER TABLE "credit_accounts"
  ADD COLUMN "membership_plan" "MembershipPlan" NOT NULL DEFAULT 'free',
  ADD COLUMN "subscription_ends_at" TIMESTAMP(3),
  ADD COLUMN "subscription_started_at" TIMESTAMP(3),
  ADD COLUMN "pending_membership_plan" "MembershipPlan",
  ADD COLUMN "pending_subscription_ends_at" TIMESTAMP(3),
  ADD COLUMN "subscription_anchor_day" INTEGER CHECK ("subscription_anchor_day" BETWEEN 1 AND 31),
  ADD COLUMN "membership_revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pack_balance_milli" INTEGER NOT NULL DEFAULT 0 CHECK ("pack_balance_milli" >= 0),
  ADD CONSTRAINT "credit_accounts_pending_membership_check" CHECK (
    ("pending_membership_plan" IS NULL AND "pending_subscription_ends_at" IS NULL)
    OR ("pending_membership_plan" IS NOT NULL AND "pending_membership_plan" <> 'free'
      AND "subscription_ends_at" IS NOT NULL AND "pending_subscription_ends_at" IS NOT NULL
      AND "pending_subscription_ends_at" > "subscription_ends_at"
    )
  );
ALTER TABLE "credit_ledger_entries" ADD COLUMN "pack_delta_milli" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "credit_accounts_membership_plan_subscription_ends_at_idx"
  ON "credit_accounts" ("membership_plan", "subscription_ends_at");

CREATE TABLE "membership_windows" (
  "id" VARCHAR(64) PRIMARY KEY,
  "user_id" VARCHAR(64) NOT NULL REFERENCES "credit_accounts" ("user_id") ON DELETE CASCADE ON UPDATE CASCADE,
  "plan" "MembershipPlan" NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL,
  "ends_at" TIMESTAMP(3) NOT NULL,
  "allowance_milli" INTEGER NOT NULL CHECK ("allowance_milli" >= 0),
  "used_milli" INTEGER NOT NULL DEFAULT 0 CHECK ("used_milli" >= 0 AND "used_milli" <= "allowance_milli"),
  CHECK ("ends_at" > "started_at")
);
CREATE UNIQUE INDEX "membership_windows_user_id_started_at_plan_key"
  ON "membership_windows" ("user_id", "started_at", "plan");
CREATE INDEX "membership_windows_user_id_ends_at_idx" ON "membership_windows" ("user_id", "ends_at");

ALTER TABLE "ai_usage_logs" ADD COLUMN "membership_window_id" VARCHAR(64), ADD COLUMN "membership_booked_at" TIMESTAMP(3);
ALTER TABLE "agent_provider_attempts" ADD COLUMN "membership_window_id" VARCHAR(64),
  ADD COLUMN "membership_reserved_milli" INTEGER NOT NULL DEFAULT 0 CHECK ("membership_reserved_milli" >= 0),
  ADD COLUMN "membership_reservation_expires_at" TIMESTAMP(3);
CREATE INDEX "agent_provider_membership_reservation_idx" ON "agent_provider_attempts" ("operation_id", "membership_reservation_expires_at")
  WHERE "membership_reserved_milli" > 0;

CREATE TABLE "billing_payments" (
  "id" VARCHAR(64) PRIMARY KEY,
  "user_id" VARCHAR(64) NOT NULL REFERENCES "credit_accounts" ("user_id") ON DELETE CASCADE ON UPDATE CASCADE,
  "product" VARCHAR(120) NOT NULL,
  "amount_fen" INTEGER NOT NULL CHECK ("amount_fen" > 0),
  "paid_at" TIMESTAMP(3) NOT NULL,
  "channel" "BillingPaymentChannel" NOT NULL,
  "status" "BillingPaymentStatus" NOT NULL
);
CREATE INDEX "billing_payments_user_id_paid_at_idx" ON "billing_payments" ("user_id", "paid_at");
