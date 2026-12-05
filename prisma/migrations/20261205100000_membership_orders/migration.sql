CREATE TYPE "MembershipProduct" AS ENUM ('plus', 'pro69', 'pro149', 'pro299', 'ultra', 'pack20', 'pack100', 'pack200', 'wechat_test');
CREATE TYPE "MembershipOrderStatus" AS ENUM ('pending', 'paid', 'expired', 'cancelled', 'review');
CREATE TYPE "MembershipPaymentMode" AS ENUM ('native', 'jsapi');

CREATE TABLE "membership_orders" (
  "id" VARCHAR(64) NOT NULL,
  "user_id" VARCHAR(64) NOT NULL,
  "product_id" "MembershipProduct" NOT NULL,
  "product" VARCHAR(120) NOT NULL,
  "amount_fen" INTEGER NOT NULL,
  "upgrade_from" "MembershipPlan",
  "upgrade_ends_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "closed_at" TIMESTAMP(3),
  "status" "MembershipOrderStatus" NOT NULL DEFAULT 'pending',
  CONSTRAINT "membership_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "membership_orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "credit_accounts"("user_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "membership_orders_positive_amount" CHECK ("amount_fen" > 0),
  CONSTRAINT "membership_orders_complete_upgrade" CHECK (("upgrade_from" IS NULL) = ("upgrade_ends_at" IS NULL))
);

CREATE TABLE "membership_payment_attempts" (
  "trade_no" VARCHAR(32) NOT NULL,
  "order_id" VARCHAR(64) NOT NULL,
  "mode" "MembershipPaymentMode" NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "closed_at" TIMESTAMP(3),
  "payment" JSONB,
  "last_queried_at" TIMESTAMP(3),
  "verified_transaction_id" VARCHAR(64),
  "verified_amount_fen" INTEGER,
  "verified_paid_at" TIMESTAMP(3),
  CONSTRAINT "membership_payment_attempts_pkey" PRIMARY KEY ("trade_no"),
  CONSTRAINT "membership_payment_attempts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "membership_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "membership_orders_user_id_status_created_at_idx" ON "membership_orders"("user_id", "status", "created_at");
CREATE UNIQUE INDEX "membership_orders_one_pending" ON "membership_orders"("user_id") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "membership_orders_one_paid_wechat_test" ON "membership_orders"("user_id")
  WHERE "product_id" = 'wechat_test' AND "status" = 'paid';
CREATE INDEX "membership_payment_attempts_order_id_idx" ON "membership_payment_attempts"("order_id");
CREATE UNIQUE INDEX "membership_payment_attempts_one_open" ON "membership_payment_attempts"("order_id") WHERE "closed_at" IS NULL;
CREATE UNIQUE INDEX "membership_payment_attempts_verified_transaction_id_key" ON "membership_payment_attempts"("verified_transaction_id");

ALTER TABLE "billing_payments" ADD COLUMN "order_id" VARCHAR(64);
CREATE UNIQUE INDEX "billing_payments_order_id_key" ON "billing_payments"("order_id");
ALTER TABLE "billing_payments" ADD CONSTRAINT "billing_payments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "membership_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
