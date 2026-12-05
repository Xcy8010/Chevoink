ALTER TABLE "agent_task_roots"
  DROP CONSTRAINT "agent_task_roots_execution_placement_check",
  ADD CONSTRAINT "agent_task_roots_execution_placement_check" CHECK (
    ("execution_location" IS NULL AND "placement_protocol_version" IS NULL)
    OR (
      "execution_location" IS NOT NULL
      AND "placement_protocol_version" IS NOT NULL
      AND "execution_location" IN ('cloud', 'device')
      AND "placement_protocol_version" = 1
    )
  );
