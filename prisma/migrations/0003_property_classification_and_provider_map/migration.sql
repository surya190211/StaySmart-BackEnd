-- Add property classification, board/rate plan metadata, and multi-provider canonical property map
ALTER TABLE "hotels"
  ADD COLUMN IF NOT EXISTS "property_type" TEXT NOT NULL DEFAULT 'hotel',
  ADD COLUMN IF NOT EXISTS "accommodation_type_code" TEXT,
  ADD COLUMN IF NOT EXISTS "content_updated_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "hotels_property_type_idx" ON "hotels"("property_type");

ALTER TABLE "hotel_prices"
  ADD COLUMN IF NOT EXISTS "board_code" TEXT,
  ADD COLUMN IF NOT EXISTS "board_type" TEXT,
  ADD COLUMN IF NOT EXISTS "rate_type" TEXT;

CREATE TABLE IF NOT EXISTS "provider_property_maps" (
  "id" TEXT NOT NULL,
  "hotel_id" TEXT NOT NULL,
  "provider_id" TEXT NOT NULL,
  "provider_hotel_id" TEXT NOT NULL,
  "accommodation_type_code" TEXT,
  "verified_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "provider_property_maps_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_property_maps_hotel_id_fkey"
    FOREIGN KEY ("hotel_id") REFERENCES "hotels"("internal_hotel_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "provider_property_maps_provider_id_provider_hotel_id_key"
  ON "provider_property_maps"("provider_id", "provider_hotel_id");
CREATE INDEX IF NOT EXISTS "provider_property_maps_hotel_id_idx"
  ON "provider_property_maps"("hotel_id");
