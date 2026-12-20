CREATE TABLE "AdminShortcuts" (
  "adminId" VARCHAR(64) PRIMARY KEY,
  "pages" TEXT[] NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE "CreationFailure" (
  "id" VARCHAR(64) PRIMARY KEY,
  "source" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "stage" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "model" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedAt" TIMESTAMP(3),
  "reviewerId" TEXT
);
CREATE UNIQUE INDEX "CreationFailure_source_operationId_key" ON "CreationFailure" ("source","operationId");
CREATE INDEX "CreationFailure_reviewedAt_createdAt_id_idx" ON "CreationFailure" ("reviewedAt","createdAt","id");
