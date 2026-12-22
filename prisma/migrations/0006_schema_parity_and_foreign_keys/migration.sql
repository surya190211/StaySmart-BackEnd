-- Migration 0006: Reconcile legacy columns from 0001_init and restore foreign-key parity with schema.prisma

-- 1. Drop NOT NULL constraint on legacy 0001 referral_url column removed from schema.prisma in 0002
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'booking_referrals' AND column_name = 'referral_url'
  ) THEN
    ALTER TABLE "booking_referrals" ALTER COLUMN "referral_url" DROP NOT NULL;
  END IF;
END $$;

-- 2. Clean up orphan hotel references if any exist before restoring foreign keys safely
DELETE FROM "saved_hotels" s
WHERE NOT EXISTS (SELECT 1 FROM "hotels" h WHERE h."internal_hotel_id" = s."hotel_id");

DELETE FROM "booking_referrals" b
WHERE NOT EXISTS (SELECT 1 FROM "hotels" h WHERE h."internal_hotel_id" = b."hotel_id");

-- 3. Restore foreign key constraints dropped when 0002 recreated hotels CASCADE
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'saved_hotels_hotel_id_fkey') THEN
    ALTER TABLE "saved_hotels"
      ADD CONSTRAINT "saved_hotels_hotel_id_fkey"
      FOREIGN KEY ("hotel_id") REFERENCES "hotels"("internal_hotel_id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'booking_referrals_hotel_id_fkey') THEN
    ALTER TABLE "booking_referrals"
      ADD CONSTRAINT "booking_referrals_hotel_id_fkey"
      FOREIGN KEY ("hotel_id") REFERENCES "hotels"("internal_hotel_id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
