CREATE TYPE "BillingPaymentRefundStatus" AS ENUM ('requested', 'processing', 'rejected', 'succeeded', 'review');
CREATE TYPE "BillingPaymentProviderRefundStatus" AS ENUM ('SUCCESS', 'PROCESSING', 'CLOSED', 'ABNORMAL');

ALTER TABLE "billing_payments"
  ADD COLUMN "term_started_at" TIMESTAMP(3),
  ADD COLUMN "term_ends_at" TIMESTAMP(3),
  ADD COLUMN "entitlement_before" JSONB,
  ADD COLUMN "entitlement_after" JSONB,
  ADD CONSTRAINT "billing_payments_complete_term" CHECK (
    ("term_started_at" IS NULL AND "term_ends_at" IS NULL AND "entitlement_before" IS NULL AND "entitlement_after" IS NULL)
    OR ("term_started_at" IS NOT NULL AND "term_ends_at" > "term_started_at" AND "term_ends_at" IS NOT NULL
      AND "entitlement_before" IS NOT NULL AND "entitlement_after" IS NOT NULL)
  );

CREATE TABLE "billing_payment_refunds" (
  "id" VARCHAR(64) NOT NULL,
  "payment_id" VARCHAR(64) NOT NULL,
  "reason" VARCHAR(500) NOT NULL,
  "status" "BillingPaymentRefundStatus" NOT NULL DEFAULT 'requested',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "prorated_fen" INTEGER,
  "refund_fen" INTEGER,
  "refund_no" VARCHAR(64),
  "provider_refund_id" VARCHAR(64),
  "provider_status" "BillingPaymentProviderRefundStatus",
  "observed_at" TIMESTAMP(3),
  "last_submitted_at" TIMESTAMP(3),
  "decision_at" TIMESTAMP(3),
  "decision_reason" VARCHAR(500),
  "decided_by_id" VARCHAR(64),
  "decided_by_name" VARCHAR(64),
  "review_reason" VARCHAR(500),
  "completed_at" TIMESTAMP(3),
  CONSTRAINT "billing_payment_refunds_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_payment_refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "billing_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "billing_payment_refunds_amount" CHECK (("prorated_fen" IS NULL OR "prorated_fen" >= 0) AND ("refund_fen" IS NULL OR "refund_fen" > 0))
);

CREATE UNIQUE INDEX "billing_payment_refunds_payment_id_key" ON "billing_payment_refunds"("payment_id");
CREATE UNIQUE INDEX "billing_payment_refunds_refund_no_key" ON "billing_payment_refunds"("refund_no");
CREATE UNIQUE INDEX "billing_payment_refunds_provider_refund_id_key" ON "billing_payment_refunds"("provider_refund_id");
CREATE INDEX "billing_payment_refunds_created_at_id_idx" ON "billing_payment_refunds"("created_at", "id");
CREATE INDEX "billing_payment_refunds_status_created_at_id_idx" ON "billing_payment_refunds"("status", "created_at", "id");
CREATE INDEX "membership_orders_created_at_id_idx" ON "membership_orders"("created_at", "id");
CREATE INDEX "membership_orders_status_created_at_id_idx" ON "membership_orders"("status", "created_at", "id");
