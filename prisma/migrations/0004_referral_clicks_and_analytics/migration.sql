-- Phase 3: Booking Readiness, Click Tracking & Startup Analytics
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "role" TEXT NOT NULL DEFAULT 'user';

ALTER TABLE "search_history"
  ADD COLUMN IF NOT EXISTS "search_session_id" TEXT,
  ADD COLUMN IF NOT EXISTS "offers_displayed" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "eligible_offers" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "search_history_search_session_id_idx" ON "search_history"("search_session_id");

ALTER TABLE "booking_referrals"
  ADD COLUMN IF NOT EXISTS "anonymous_session_id" TEXT,
  ADD COLUMN IF NOT EXISTS "search_session_id" TEXT,
  ADD COLUMN IF NOT EXISTS "offer_id" TEXT,
  ADD COLUMN IF NOT EXISTS "original_price" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "updated_price_inr" INTEGER,
  ADD COLUMN IF NOT EXISTS "price_changed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "redirect_status" TEXT NOT NULL DEFAULT 'REDIRECT_UNAVAILABLE',
  ADD COLUMN IF NOT EXISTS "is_confirmed_booking" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "confirmed_commission" DOUBLE PRECISION,
  ALTER COLUMN "outbound_url" DROP NOT NULL;

CREATE INDEX IF NOT EXISTS "booking_referrals_provider_id_created_at_idx" ON "booking_referrals"("provider_id", "created_at");
CREATE INDEX IF NOT EXISTS "booking_referrals_search_session_id_idx" ON "booking_referrals"("search_session_id");

CREATE TABLE IF NOT EXISTS "analytics_events" (
  "id" TEXT NOT NULL,
  "event_type" TEXT NOT NULL,
  "search_session_id" TEXT,
  "anonymous_session_id" TEXT,
  "user_id" TEXT,
  "hotel_id" TEXT,
  "provider_id" TEXT,
  "offer_id" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "analytics_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "analytics_events_event_type_created_at_idx" ON "analytics_events"("event_type", "created_at");
CREATE INDEX IF NOT EXISTS "analytics_events_search_session_id_idx" ON "analytics_events"("search_session_id");
