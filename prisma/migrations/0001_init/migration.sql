-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "hashed_password" TEXT NOT NULL,
    "phone_number" TEXT,
    "dpdp_consent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_profiles" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "preferred_currency" TEXT NOT NULL DEFAULT 'INR',
    "preferred_destinations" JSONB NOT NULL DEFAULT '[]',
    "travel_preferences" JSONB NOT NULL DEFAULT '{}',
    "budget_preferences" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hotels" (
    "id" TEXT NOT NULL,
    "hotel_name" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'Boutique Hotel',
    "property_type" TEXT NOT NULL DEFAULT 'hotel',
    "stay_type" TEXT NOT NULL DEFAULT 'Hotels',
    "description" TEXT NOT NULL,
    "short_description" TEXT,
    "address" TEXT NOT NULL,
    "neighborhood" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT,
    "country" TEXT NOT NULL DEFAULT 'India',
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "star_rating" DOUBLE PRECISION NOT NULL,
    "review_count" INTEGER NOT NULL DEFAULT 0,
    "popularity" INTEGER NOT NULL DEFAULT 50,
    "amenities" JSONB NOT NULL DEFAULT '[]',
    "tags" JSONB NOT NULL DEFAULT '[]',
    "rooms" JSONB NOT NULL DEFAULT '[]',
    "images" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hotels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hotel_prices" (
    "id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "booking_provider" TEXT NOT NULL,
    "room_type" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "normalized_inr" INTEGER NOT NULL,
    "taxes_and_fees_inr" INTEGER NOT NULL DEFAULT 0,
    "availability" TEXT NOT NULL,
    "is_lowest" BOOLEAN NOT NULL DEFAULT false,
    "booking_url" TEXT NOT NULL,
    "is_sample_data" BOOLEAN NOT NULL DEFAULT true,
    "last_updated" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hotel_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_history" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "destination" TEXT NOT NULL,
    "check_in_date" TIMESTAMP(3) NOT NULL,
    "check_out_date" TIMESTAMP(3) NOT NULL,
    "guests" INTEGER NOT NULL DEFAULT 2,
    "rooms" INTEGER NOT NULL DEFAULT 1,
    "stay_type" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "search_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_hotels" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "hotel_id" TEXT NOT NULL,
    "saved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "saved_hotels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_referrals" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "hotel_id" TEXT NOT NULL,
    "booking_provider" TEXT NOT NULL,
    "room_type" TEXT,
    "nightly_price_inr" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'INR',
    "dates" TEXT,
    "referral_url" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'Sample Referral Recorded',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_recommendations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "recommendation_type" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "query_prompt" TEXT,
    "recommendation_data" JSONB NOT NULL,
    "provider_used" TEXT NOT NULL DEFAULT 'deterministic-fallback',
    "is_fallback" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_recommendations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE INDEX "users_email_idx" ON "users"("email");
CREATE UNIQUE INDEX "user_profiles_user_id_key" ON "user_profiles"("user_id");
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");
CREATE INDEX "password_reset_tokens_user_id_expires_at_idx" ON "password_reset_tokens"("user_id", "expires_at");
CREATE INDEX "hotels_city_country_idx" ON "hotels"("city", "country");
CREATE INDEX "hotels_property_type_idx" ON "hotels"("property_type");
CREATE INDEX "hotels_star_rating_idx" ON "hotels"("star_rating");
CREATE INDEX "hotel_prices_hotel_id_idx" ON "hotel_prices"("hotel_id");
CREATE INDEX "hotel_prices_normalized_inr_idx" ON "hotel_prices"("normalized_inr");
CREATE INDEX "search_history_user_id_created_at_idx" ON "search_history"("user_id", "created_at");
CREATE INDEX "search_history_destination_idx" ON "search_history"("destination");
CREATE UNIQUE INDEX "saved_hotels_user_id_hotel_id_key" ON "saved_hotels"("user_id", "hotel_id");
CREATE INDEX "saved_hotels_user_id_saved_at_idx" ON "saved_hotels"("user_id", "saved_at");
CREATE INDEX "booking_referrals_user_id_created_at_idx" ON "booking_referrals"("user_id", "created_at");
CREATE INDEX "booking_referrals_hotel_id_idx" ON "booking_referrals"("hotel_id");
CREATE INDEX "ai_recommendations_user_id_created_at_idx" ON "ai_recommendations"("user_id", "created_at");
CREATE INDEX "ai_recommendations_destination_idx" ON "ai_recommendations"("destination");

-- AddForeignKey
ALTER TABLE "user_profiles" ADD CONSTRAINT "user_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "hotel_prices" ADD CONSTRAINT "hotel_prices_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "search_history" ADD CONSTRAINT "search_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "saved_hotels" ADD CONSTRAINT "saved_hotels_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "saved_hotels" ADD CONSTRAINT "saved_hotels_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "booking_referrals" ADD CONSTRAINT "booking_referrals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "booking_referrals" ADD CONSTRAINT "booking_referrals_hotel_id_fkey" FOREIGN KEY ("hotel_id") REFERENCES "hotels"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ai_recommendations" ADD CONSTRAINT "ai_recommendations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
