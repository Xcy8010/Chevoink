ALTER TABLE "membership_windows"
  ADD COLUMN "cycle_started_at" TIMESTAMP(3),
  ADD COLUMN "closed_at" TIMESTAMP(3);

-- Preserve the reset schedule of periods that already recorded plan usage,
-- including periods whose usage was later refunded. Unused paid windows wait
-- for their first confirmed charge.
UPDATE "membership_windows" AS w
SET "cycle_started_at" = w."started_at"
WHERE w."plan" = 'free' OR w."used_milli" > 0 OR EXISTS (
  SELECT 1 FROM "credit_ledger_entries" AS l
  WHERE l."user_id" = w."user_id" AND l."daily_delta_milli" < 0
    AND l."metadata" ->> 'membershipWindowId' = w."id"
);
