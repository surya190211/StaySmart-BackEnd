-- Migration 0002: Enforce verified provider hotel & offer schema (no fictional hotels)
DROP TABLE IF EXISTS "hotel_prices";
DROP TABLE IF EXISTS "hotels" CASCADE;

CREATE TABLE "hotels" (
    "internal_hotel_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "provider_hotel_id" TEXT NOT NULL,
    "hotel_name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "state" TEXT,
    "country" TEXT NOT NULL DEFAULT 'India',
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "description" TEXT,
    "amenities" JSONB NOT NULL DEFAULT '[]',
    "images" JSONB NOT NULL DEFAULT '[]',
    "rating" DOUBLE PRECISION,
    "rating_source" TEXT,
    "provider_sources" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hotels_pkey" PRIMARY KEY ("internal_hotel_id")
);

CREATE TABLE "hotel_prices" (
    "id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "provider_hotel_id" TEXT NOT NULL,
    "offer_id" TEXT,
    "room_type" TEXT NOT NULL,
    "check_in" TIMESTAMP(3) NOT NULL,
    "check_out" TIMESTAMP(3) NOT NULL,
    "guest_count" INTEGER NOT NULL DEFAULT 2,
    "room_count" INTEGER NOT NULL DEFAULT 1,
    "base_price" DOUBLE PRECISION NOT NULL,
    "taxes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "total_price" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "normalized_total_inr" INTEGER NOT NULL,
    "cancellation_policy" TEXT NOT NULL,
    "availability_status" TEXT NOT NULL,
    "offer_timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outbound_url" TEXT,

    CONSTRAINT "hotel_prices_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "saved_hotels" ADD COLUMN IF NOT EXISTS "provider_id" TEXT;
ALTER TABLE "saved_hotels" ADD COLUMN IF NOT EXISTS "provider_hotel_id" TEXT;
ALTER TABLE "saved_hotels" ADD COLUMN IF NOT EXISTS "hotel_snapshot" JSONB;

ALTER TABLE "booking_referrals" ADD COLUMN IF NOT EXISTS "provider_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "booking_referrals" ADD COLUMN IF NOT EXISTS "provider_hotel_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "booking_referrals" ADD COLUMN IF NOT EXISTS "total_price_inr" INTEGER;
ALTER TABLE "booking_referrals" ADD COLUMN IF NOT EXISTS "check_in" TEXT;
ALTER TABLE "booking_referrals" ADD COLUMN IF NOT EXISTS "check_out" TEXT;
ALTER TABLE "booking_referrals" ADD COLUMN IF NOT EXISTS "outbound_url" TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX "hotels_provider_id_provider_hotel_id_key" ON "hotels"("provider_id", "provider_hotel_id");
CREATE INDEX "hotels_city_country_idx" ON "hotels"("city", "country");
CREATE INDEX "hotels_rating_idx" ON "hotels"("rating");
CREATE INDEX "hotel_prices_hotel_id_idx" ON "hotel_prices"("hotel_id");
CREATE INDEX "hotel_prices_check_in_check_out_guest_count_room_count_idx" ON "hotel_prices"("check_in", "check_out", "guest_count", "room_count");
CREATE INDEX "hotel_prices_normalized_total_inr_idx" ON "hotel_prices"("normalized_total_inr");

ALTER TABLE "hotel_prices" ADD CONSTRAINT "hotel_prices_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("internal_hotel_id") ON DELETE CASCADE ON UPDATE CASCADE;
