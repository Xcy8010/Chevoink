ALTER TABLE "agent_task_roots"
  ADD COLUMN "execution_location" VARCHAR(16),
  ADD COLUMN "placement_protocol_version" INTEGER,
  ADD CONSTRAINT "agent_task_roots_execution_placement_check" CHECK (
    ("execution_location" IS NULL AND "placement_protocol_version" IS NULL)
    OR (
      "execution_location" IS NOT NULL
      AND "placement_protocol_version" IS NOT NULL
      AND "execution_location" = 'cloud'
      AND "placement_protocol_version" = 1
    )
  );
