-- NULL marks legacy rows. They never grant public access inside a restricted work.
ALTER TABLE "chapters" ADD COLUMN "publication_scope" TEXT;
CREATE TABLE "publication_jobs" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "plan_id" TEXT NOT NULL,
  "owner" TEXT NOT NULL,
  "novel_id" TEXT NOT NULL,
  "chapter_id" TEXT NOT NULL,
  "due_at" TIMESTAMP(3) NOT NULL,
  "state" TEXT NOT NULL,
  "generation" INTEGER NOT NULL DEFAULT 1,
  "details" JSONB NOT NULL,
  "receipt" JSONB,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "publication_jobs_plan_id_chapter_id_due_at_key" ON "publication_jobs"("plan_id","chapter_id","due_at");
CREATE INDEX "publication_jobs_owner_novel_id_state_idx" ON "publication_jobs"("owner","novel_id","state");
CREATE INDEX "publication_jobs_state_due_at_idx" ON "publication_jobs"("state","due_at");
