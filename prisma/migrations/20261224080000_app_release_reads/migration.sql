CREATE TABLE "app_release_reads" (
    "user_id" VARCHAR(64) NOT NULL,
    "activation_key" VARCHAR(24) NOT NULL,
    CONSTRAINT "app_release_reads_pkey" PRIMARY KEY ("user_id", "activation_key")
);
ALTER TABLE "app_release_reads" ADD CONSTRAINT "app_release_reads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
