-- Additive: existing hosted plans remain unchanged.
CREATE TABLE "ExperiencePublishReceipt" (
  "hostId" TEXT NOT NULL,
  "requestId" VARCHAR(128) NOT NULL,
  "payloadHash" VARCHAR(64) NOT NULL,
  "experienceId" TEXT,
  CONSTRAINT "ExperiencePublishReceipt_pkey" PRIMARY KEY ("hostId", "requestId")
);
CREATE UNIQUE INDEX "ExperiencePublishReceipt_experienceId_key" ON "ExperiencePublishReceipt"("experienceId");
ALTER TABLE "ExperiencePublishReceipt" ADD CONSTRAINT "ExperiencePublishReceipt_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ExperiencePublishReceipt" ADD CONSTRAINT "ExperiencePublishReceipt_experienceId_fkey" FOREIGN KEY ("experienceId") REFERENCES "Experience"("id") ON DELETE SET NULL ON UPDATE CASCADE;
