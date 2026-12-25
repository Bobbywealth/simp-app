-- Existing subscriptions are retained, but require an authenticated
-- browser re-registration before dispatch. No existing rows are changed.
ALTER TABLE "PushToken" ADD COLUMN "sessionFamilyId" TEXT;
