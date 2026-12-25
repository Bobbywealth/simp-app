-- No existing stream records are rewritten or reclassified.
ALTER TYPE "LiveStreamStatus" ADD VALUE IF NOT EXISTS 'PENDING';
ALTER TABLE "LiveStream"
  ADD COLUMN "publishedAt" TIMESTAMP(3),
  ADD COLUMN "lastPublicationCheckAt" TIMESTAMP(3),
  ADD COLUMN "mediaMissingSince" TIMESTAMP(3),
  ADD COLUMN "providerCleanupPending" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "providerCleanupRevision" INTEGER NOT NULL DEFAULT 0;
