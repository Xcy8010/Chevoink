ALTER TABLE "agent_run_leases"
  ADD COLUMN "device_effect_active" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "device_effect_sequence" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_device_effect_state" VARCHAR(16);
