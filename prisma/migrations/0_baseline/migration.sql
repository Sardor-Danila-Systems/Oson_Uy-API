-- CreateEnum
CREATE TYPE "ProjectMemberRole" AS ENUM ('OWNER', 'ADMIN', 'MANAGER', 'SALES');

-- CreateEnum
CREATE TYPE "SubscriptionPlan" AS ENUM ('START', 'PRO', 'PREMIUM', 'ULTIMATE');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIAL', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "BillingProvider" AS ENUM ('PAYME', 'CLICK');

-- CreateEnum
CREATE TYPE "PromoBenefitType" AS ENUM ('FREE_DAYS', 'PERCENT_OFF');

-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'CONTACTED', 'MEETING', 'RESERVED', 'SOLD', 'CANCELED');

-- CreateEnum
CREATE TYPE "ApartmentStatus" AS ENUM ('AVAILABLE', 'RESERVED', 'SOLD', 'INSTALLMENT', 'MORTGAGE', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "RenovationState" AS ENUM ('WITHOUT_RENOVATION', 'WITH_RENOVATION', 'DESIGNER_RENOVATION');

-- CreateEnum
CREATE TYPE "ApartmentClass" AS ENUM ('ECONOMY', 'COMFORT', 'BUSINESS', 'PREMIUM');

-- CreateEnum
CREATE TYPE "ContractStatus" AS ENUM ('ACTIVE', 'BOOKED', 'COMPLETED', 'CANCELED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'INSTALLMENT', 'MORTGAGE', 'FULL');

-- CreateEnum
CREATE TYPE "CustomerPaymentType" AS ENUM ('DEPOSIT', 'INSTALLMENT', 'FULL', 'OTHER');

-- CreateEnum
CREATE TYPE "PayMethod" AS ENUM ('CASH', 'P2P', 'BANK');

-- CreateEnum
CREATE TYPE "ConstructionStageKey" AS ENUM ('FOUNDATION', 'FRAME', 'FACADE', 'INTERIOR', 'LANDSCAPING');

-- CreateEnum
CREATE TYPE "Scene3DStatus" AS ENUM ('DRAFT', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "Asset3DKind" AS ENUM ('EXTERIOR', 'INTERIOR', 'SITE', 'TILESET');

-- CreateEnum
CREATE TYPE "Asset3DStatus" AS ENUM ('UPLOADED', 'PROCESSING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "developers" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "passwordHash" TEXT,
    "qrCodeUrl" TEXT,
    "phone" TEXT,
    "legal_address" TEXT,
    "office_address" TEXT,
    "website" TEXT,
    "description" TEXT,
    "logo_url" TEXT,
    "telegram_chat_id" TEXT,
    "telegram_link_token" TEXT,
    "telegram_link_expires_at" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "developers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "developer_devices" (
    "id" SERIAL NOT NULL,
    "developer_id" INTEGER NOT NULL,
    "expo_push_token" TEXT NOT NULL,
    "platform" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "developer_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "developer_sessions" (
    "id" SERIAL NOT NULL,
    "developerId" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "developer_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT NOT NULL,
    "district" TEXT,
    "description" TEXT,
    "advantages" TEXT[],
    "materials" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "has_installment" BOOLEAN NOT NULL DEFAULT false,
    "building_count" INTEGER,
    "corpus_count" INTEGER,
    "ceiling_height_m" DOUBLE PRECISION,
    "has_surface_parking" BOOLEAN NOT NULL DEFAULT false,
    "has_underground_parking" BOOLEAN NOT NULL DEFAULT false,
    "surface_parking_spaces" INTEGER,
    "underground_parking_spaces" INTEGER,
    "elevators_count" INTEGER,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "mapEmbedUrl" TEXT,
    "qrCodeUrl" TEXT,
    "totalFloors" INTEGER,
    "totalUnits" INTEGER,
    "badgeVerified" BOOLEAN NOT NULL DEFAULT false,
    "badgeTrusted" BOOLEAN NOT NULL DEFAULT false,
    "topInCatalog" BOOLEAN NOT NULL DEFAULT false,
    "topInHome" BOOLEAN NOT NULL DEFAULT false,
    "deliveryDate" TEXT NOT NULL,
    "imageUrl" TEXT NOT NULL DEFAULT '',
    "videoUrl" TEXT,
    "developerId" INTEGER NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_members" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "developerId" INTEGER NOT NULL,
    "role" "ProjectMemberRole" NOT NULL DEFAULT 'MANAGER',
    "permissions" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_progress_milestones" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "photo_urls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_progress_milestones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_floors" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "floor" INTEGER NOT NULL,
    "price_per_m2" DOUBLE PRECISION NOT NULL,
    "title" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_floors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_floor_area_options" (
    "id" SERIAL NOT NULL,
    "project_floor_id" INTEGER NOT NULL,
    "area_sqm" DOUBLE PRECISION NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "project_floor_area_options_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_floor_layouts" (
    "id" SERIAL NOT NULL,
    "project_floor_id" INTEGER NOT NULL,
    "image_url" TEXT NOT NULL,
    "title" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "project_floor_layouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "layout_variants" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "project_floor_layout_id" INTEGER NOT NULL,
    "code" TEXT,
    "model_3d_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "layout_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apartments" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "section_key" TEXT NOT NULL DEFAULT '',
    "layout_variant_id" INTEGER,
    "number" TEXT NOT NULL,
    "floor" INTEGER NOT NULL,
    "rooms" INTEGER NOT NULL,
    "area_sqm" DOUBLE PRECISION NOT NULL,
    "price_uzs" BIGINT,
    "price_per_m2_uzs" BIGINT,
    "status" "ApartmentStatus" NOT NULL DEFAULT 'AVAILABLE',
    "renovation_state" "RenovationState" NOT NULL DEFAULT 'WITHOUT_RENOVATION',
    "apartment_class" "ApartmentClass" NOT NULL DEFAULT 'ECONOMY',
    "layout_image_url" TEXT,
    "model_3d_url" TEXT,
    "crm_metadata" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "building_id" INTEGER,
    "mesh_node" TEXT,
    "mesh_mapped" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "apartments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "buildings" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT,
    "floors_count" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "buildings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scenes_3d" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "status" "Scene3DStatus" NOT NULL DEFAULT 'DRAFT',
    "published_asset_id" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "spawn_position" JSONB,
    "spawn_target" JSONB,
    "navmesh_url" TEXT,
    "manifest_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scenes_3d_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets_3d" (
    "id" SERIAL NOT NULL,
    "scene_id" INTEGER NOT NULL,
    "building_id" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "kind" "Asset3DKind" NOT NULL DEFAULT 'EXTERIOR',
    "format" TEXT NOT NULL DEFAULT 'glb',
    "status" "Asset3DStatus" NOT NULL DEFAULT 'UPLOADED',
    "raw_url" TEXT NOT NULL,
    "optimized_url" TEXT,
    "manifest_url" TEXT,
    "size_bytes" BIGINT,
    "triangles" INTEGER,
    "draw_calls" INTEGER,
    "bbox" JSONB,
    "lod_levels" INTEGER NOT NULL DEFAULT 1,
    "checksum" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "assets_3d_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "apartment_id" INTEGER,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "passport_series" TEXT,
    "passport_number" TEXT,
    "passport_issued_by" TEXT,
    "passport_issued_at" TIMESTAMP(3),
    "pinfl" TEXT,
    "birth_date" TIMESTAMP(3),
    "address" TEXT,
    "city" TEXT,
    "region" TEXT,
    "email" TEXT,
    "access_code" TEXT NOT NULL,
    "verification_token" TEXT,
    "total_price_uzs" BIGINT,
    "monthly_due_uzs" BIGINT,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_sessions" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_payments" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "contract_id" INTEGER,
    "amount_uzs" BIGINT NOT NULL,
    "paid_at" TIMESTAMP(3) NOT NULL,
    "comment" TEXT,
    "type" "CustomerPaymentType" NOT NULL DEFAULT 'OTHER',
    "method" "PayMethod" NOT NULL DEFAULT 'CASH',
    "receipt_url" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_documents" (
    "id" SERIAL NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "contract_id" INTEGER,
    "title" TEXT NOT NULL,
    "file_url" TEXT NOT NULL,
    "mime_type" TEXT,
    "is_contract" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contracts" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "apartment_id" INTEGER NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "manager_id" INTEGER,
    "broker_id" INTEGER,
    "number" TEXT NOT NULL,
    "status" "ContractStatus" NOT NULL DEFAULT 'ACTIVE',
    "paymentMethod" "PaymentMethod" NOT NULL DEFAULT 'INSTALLMENT',
    "total_price_uzs" BIGINT NOT NULL,
    "discount_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "first_payment_uzs" BIGINT NOT NULL DEFAULT 0,
    "term_months" INTEGER NOT NULL DEFAULT 1,
    "monthly_amount_uzs" BIGINT,
    "payment_day" INTEGER,
    "contract_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_schedule_items" (
    "id" SERIAL NOT NULL,
    "contract_id" INTEGER NOT NULL,
    "payment_id" INTEGER,
    "due_date" TIMESTAMP(3) NOT NULL,
    "amount_uzs" BIGINT NOT NULL,
    "is_paid" BOOLEAN NOT NULL DEFAULT false,
    "paid_at" TIMESTAMP(3),
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "payment_schedule_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_templates" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'uz',
    "type" TEXT NOT NULL,
    "template_url" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "variables" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contract_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'Прочее',
    "amount_uzs" BIGINT NOT NULL,
    "method" "PayMethod" NOT NULL DEFAULT 'CASH',
    "spent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "comment" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_transfers" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "from_method" "PayMethod" NOT NULL,
    "to_method" "PayMethod" NOT NULL,
    "amount_uzs" BIGINT NOT NULL,
    "comment" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "details" JSONB,
    "developer_id" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leads" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "floor_id" INTEGER,
    "projectId" INTEGER,
    "apartment_id" INTEGER,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_feedback" (
    "id" SERIAL NOT NULL,
    "leadId" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "rating" INTEGER,
    "comment" TEXT,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_media" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "mimeType" TEXT,
    "optimizedSize" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_reviews" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "building_progress" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "percent_complete" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "building_progress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "construction_stages" (
    "id" SERIAL NOT NULL,
    "building_progress_id" INTEGER NOT NULL,
    "stage_key" "ConstructionStageKey" NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "construction_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_subscriptions" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "plan" "SubscriptionPlan" NOT NULL DEFAULT 'START',
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'TRIAL',
    "trialStartsAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "currentPeriodStart" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "provider" "BillingProvider",
    "externalRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_codes" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "benefit_type" "PromoBenefitType" NOT NULL,
    "free_days" INTEGER,
    "percent_off" INTEGER,
    "plan" "SubscriptionPlan",
    "starts_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "max_redemptions" INTEGER,
    "redeemed_count" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "promo_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "promo_redemptions" (
    "id" SERIAL NOT NULL,
    "promo_code_id" INTEGER NOT NULL,
    "developer_id" INTEGER,
    "project_id" INTEGER,
    "redeemed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "promo_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_invoices" (
    "id" SERIAL NOT NULL,
    "projectId" INTEGER NOT NULL,
    "provider" "BillingProvider" NOT NULL,
    "amountUsd" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "externalRef" TEXT,
    "checkoutUrl" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "billing_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_webhook_events" (
    "id" SERIAL NOT NULL,
    "provider" "BillingProvider" NOT NULL,
    "externalRef" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "signature" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "developers_email_key" ON "developers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "developers_telegram_link_token_key" ON "developers"("telegram_link_token");

-- CreateIndex
CREATE UNIQUE INDEX "developer_devices_expo_push_token_key" ON "developer_devices"("expo_push_token");

-- CreateIndex
CREATE INDEX "developer_devices_developer_id_idx" ON "developer_devices"("developer_id");

-- CreateIndex
CREATE UNIQUE INDEX "developer_sessions_token_key" ON "developer_sessions"("token");

-- CreateIndex
CREATE INDEX "developer_sessions_developerId_idx" ON "developer_sessions"("developerId");

-- CreateIndex
CREATE INDEX "developer_sessions_token_idx" ON "developer_sessions"("token");

-- CreateIndex
CREATE INDEX "projects_developerId_idx" ON "projects"("developerId");

-- CreateIndex
CREATE INDEX "project_members_developerId_idx" ON "project_members"("developerId");

-- CreateIndex
CREATE UNIQUE INDEX "project_members_projectId_developerId_key" ON "project_members"("projectId", "developerId");

-- CreateIndex
CREATE INDEX "project_progress_milestones_project_id_idx" ON "project_progress_milestones"("project_id");

-- CreateIndex
CREATE INDEX "project_floors_projectId_idx" ON "project_floors"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "project_floors_projectId_floor_key" ON "project_floors"("projectId", "floor");

-- CreateIndex
CREATE INDEX "project_floor_area_options_project_floor_id_idx" ON "project_floor_area_options"("project_floor_id");

-- CreateIndex
CREATE INDEX "project_floor_layouts_project_floor_id_idx" ON "project_floor_layouts"("project_floor_id");

-- CreateIndex
CREATE UNIQUE INDEX "layout_variants_project_floor_layout_id_key" ON "layout_variants"("project_floor_layout_id");

-- CreateIndex
CREATE INDEX "layout_variants_project_id_idx" ON "layout_variants"("project_id");

-- CreateIndex
CREATE INDEX "apartments_project_id_floor_idx" ON "apartments"("project_id", "floor");

-- CreateIndex
CREATE INDEX "apartments_project_id_status_idx" ON "apartments"("project_id", "status");

-- CreateIndex
CREATE INDEX "apartments_layout_variant_id_idx" ON "apartments"("layout_variant_id");

-- CreateIndex
CREATE INDEX "apartments_building_id_idx" ON "apartments"("building_id");

-- CreateIndex
CREATE UNIQUE INDEX "apartments_project_id_section_key_number_key" ON "apartments"("project_id", "section_key", "number");

-- CreateIndex
CREATE INDEX "buildings_project_id_idx" ON "buildings"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "buildings_project_id_key_key" ON "buildings"("project_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "scenes_3d_project_id_key" ON "scenes_3d"("project_id");

-- CreateIndex
CREATE INDEX "assets_3d_scene_id_idx" ON "assets_3d"("scene_id");

-- CreateIndex
CREATE INDEX "assets_3d_building_id_idx" ON "assets_3d"("building_id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_access_code_key" ON "customers"("access_code");

-- CreateIndex
CREATE UNIQUE INDEX "customers_verification_token_key" ON "customers"("verification_token");

-- CreateIndex
CREATE INDEX "customers_project_id_idx" ON "customers"("project_id");

-- CreateIndex
CREATE INDEX "customers_phone_idx" ON "customers"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "customer_sessions_token_key" ON "customer_sessions"("token");

-- CreateIndex
CREATE INDEX "customer_sessions_customer_id_idx" ON "customer_sessions"("customer_id");

-- CreateIndex
CREATE INDEX "customer_sessions_token_idx" ON "customer_sessions"("token");

-- CreateIndex
CREATE INDEX "customer_payments_customer_id_idx" ON "customer_payments"("customer_id");

-- CreateIndex
CREATE INDEX "customer_payments_contract_id_idx" ON "customer_payments"("contract_id");

-- CreateIndex
CREATE INDEX "customer_documents_customer_id_idx" ON "customer_documents"("customer_id");

-- CreateIndex
CREATE INDEX "customer_documents_contract_id_idx" ON "customer_documents"("contract_id");

-- CreateIndex
CREATE UNIQUE INDEX "contracts_number_key" ON "contracts"("number");

-- CreateIndex
CREATE INDEX "contracts_project_id_idx" ON "contracts"("project_id");

-- CreateIndex
CREATE INDEX "contracts_customer_id_idx" ON "contracts"("customer_id");

-- CreateIndex
CREATE INDEX "contracts_apartment_id_idx" ON "contracts"("apartment_id");

-- CreateIndex
CREATE INDEX "contracts_status_idx" ON "contracts"("status");

-- CreateIndex
CREATE INDEX "payment_schedule_items_contract_id_idx" ON "payment_schedule_items"("contract_id");

-- CreateIndex
CREATE INDEX "payment_schedule_items_due_date_idx" ON "payment_schedule_items"("due_date");

-- CreateIndex
CREATE INDEX "contract_templates_project_id_idx" ON "contract_templates"("project_id");

-- CreateIndex
CREATE INDEX "expenses_project_id_spent_at_idx" ON "expenses"("project_id", "spent_at");

-- CreateIndex
CREATE INDEX "cash_transfers_project_id_idx" ON "cash_transfers"("project_id");

-- CreateIndex
CREATE INDEX "audit_logs_project_id_created_at_idx" ON "audit_logs"("project_id", "created_at");

-- CreateIndex
CREATE INDEX "leads_projectId_idx" ON "leads"("projectId");

-- CreateIndex
CREATE INDEX "leads_status_idx" ON "leads"("status");

-- CreateIndex
CREATE INDEX "leads_floor_id_idx" ON "leads"("floor_id");

-- CreateIndex
CREATE INDEX "leads_apartment_id_idx" ON "leads"("apartment_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_feedback_leadId_key" ON "lead_feedback"("leadId");

-- CreateIndex
CREATE UNIQUE INDEX "lead_feedback_token_key" ON "lead_feedback"("token");

-- CreateIndex
CREATE INDEX "lead_feedback_token_idx" ON "lead_feedback"("token");

-- CreateIndex
CREATE INDEX "project_media_projectId_idx" ON "project_media"("projectId");

-- CreateIndex
CREATE INDEX "project_reviews_projectId_idx" ON "project_reviews"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "building_progress_project_id_key" ON "building_progress"("project_id");

-- CreateIndex
CREATE INDEX "construction_stages_building_progress_id_idx" ON "construction_stages"("building_progress_id");

-- CreateIndex
CREATE UNIQUE INDEX "construction_stages_building_progress_id_stage_key_key" ON "construction_stages"("building_progress_id", "stage_key");

-- CreateIndex
CREATE UNIQUE INDEX "project_subscriptions_projectId_key" ON "project_subscriptions"("projectId");

-- CreateIndex
CREATE INDEX "project_subscriptions_status_idx" ON "project_subscriptions"("status");

-- CreateIndex
CREATE INDEX "project_subscriptions_plan_idx" ON "project_subscriptions"("plan");

-- CreateIndex
CREATE UNIQUE INDEX "promo_codes_code_key" ON "promo_codes"("code");

-- CreateIndex
CREATE INDEX "promo_codes_active_idx" ON "promo_codes"("active");

-- CreateIndex
CREATE INDEX "promo_codes_expires_at_idx" ON "promo_codes"("expires_at");

-- CreateIndex
CREATE INDEX "promo_redemptions_promo_code_id_idx" ON "promo_redemptions"("promo_code_id");

-- CreateIndex
CREATE INDEX "promo_redemptions_developer_id_idx" ON "promo_redemptions"("developer_id");

-- CreateIndex
CREATE INDEX "promo_redemptions_project_id_idx" ON "promo_redemptions"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "promo_redemptions_promo_code_id_developer_id_project_id_key" ON "promo_redemptions"("promo_code_id", "developer_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "billing_invoices_externalRef_key" ON "billing_invoices"("externalRef");

-- CreateIndex
CREATE INDEX "billing_invoices_projectId_idx" ON "billing_invoices"("projectId");

-- CreateIndex
CREATE INDEX "billing_invoices_provider_status_idx" ON "billing_invoices"("provider", "status");

-- CreateIndex
CREATE INDEX "billing_webhook_events_externalRef_idx" ON "billing_webhook_events"("externalRef");

-- CreateIndex
CREATE UNIQUE INDEX "billing_webhook_events_provider_externalRef_status_key" ON "billing_webhook_events"("provider", "externalRef", "status");

-- AddForeignKey
ALTER TABLE "developer_devices" ADD CONSTRAINT "developer_devices_developer_id_fkey" FOREIGN KEY ("developer_id") REFERENCES "developers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "developer_sessions" ADD CONSTRAINT "developer_sessions_developerId_fkey" FOREIGN KEY ("developerId") REFERENCES "developers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_developerId_fkey" FOREIGN KEY ("developerId") REFERENCES "developers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_developerId_fkey" FOREIGN KEY ("developerId") REFERENCES "developers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_progress_milestones" ADD CONSTRAINT "project_progress_milestones_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_floors" ADD CONSTRAINT "project_floors_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_floor_area_options" ADD CONSTRAINT "project_floor_area_options_project_floor_id_fkey" FOREIGN KEY ("project_floor_id") REFERENCES "project_floors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_floor_layouts" ADD CONSTRAINT "project_floor_layouts_project_floor_id_fkey" FOREIGN KEY ("project_floor_id") REFERENCES "project_floors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_variants" ADD CONSTRAINT "layout_variants_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_variants" ADD CONSTRAINT "layout_variants_project_floor_layout_id_fkey" FOREIGN KEY ("project_floor_layout_id") REFERENCES "project_floor_layouts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartments" ADD CONSTRAINT "apartments_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartments" ADD CONSTRAINT "apartments_layout_variant_id_fkey" FOREIGN KEY ("layout_variant_id") REFERENCES "layout_variants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apartments" ADD CONSTRAINT "apartments_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "buildings" ADD CONSTRAINT "buildings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scenes_3d" ADD CONSTRAINT "scenes_3d_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets_3d" ADD CONSTRAINT "assets_3d_scene_id_fkey" FOREIGN KEY ("scene_id") REFERENCES "scenes_3d"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets_3d" ADD CONSTRAINT "assets_3d_building_id_fkey" FOREIGN KEY ("building_id") REFERENCES "buildings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_apartment_id_fkey" FOREIGN KEY ("apartment_id") REFERENCES "apartments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_sessions" ADD CONSTRAINT "customer_sessions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_documents" ADD CONSTRAINT "customer_documents_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_documents" ADD CONSTRAINT "customer_documents_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_apartment_id_fkey" FOREIGN KEY ("apartment_id") REFERENCES "apartments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_manager_id_fkey" FOREIGN KEY ("manager_id") REFERENCES "developers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_broker_id_fkey" FOREIGN KEY ("broker_id") REFERENCES "developers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_schedule_items" ADD CONSTRAINT "payment_schedule_items_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_schedule_items" ADD CONSTRAINT "payment_schedule_items_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "customer_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_templates" ADD CONSTRAINT "contract_templates_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_transfers" ADD CONSTRAINT "cash_transfers_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_developer_id_fkey" FOREIGN KEY ("developer_id") REFERENCES "developers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_floor_id_fkey" FOREIGN KEY ("floor_id") REFERENCES "project_floors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_apartment_id_fkey" FOREIGN KEY ("apartment_id") REFERENCES "apartments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_feedback" ADD CONSTRAINT "lead_feedback_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_media" ADD CONSTRAINT "project_media_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_reviews" ADD CONSTRAINT "project_reviews_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "building_progress" ADD CONSTRAINT "building_progress_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "construction_stages" ADD CONSTRAINT "construction_stages_building_progress_id_fkey" FOREIGN KEY ("building_progress_id") REFERENCES "building_progress"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_subscriptions" ADD CONSTRAINT "project_subscriptions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_promo_code_id_fkey" FOREIGN KEY ("promo_code_id") REFERENCES "promo_codes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_developer_id_fkey" FOREIGN KEY ("developer_id") REFERENCES "developers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "promo_redemptions" ADD CONSTRAINT "promo_redemptions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_invoices" ADD CONSTRAINT "billing_invoices_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

