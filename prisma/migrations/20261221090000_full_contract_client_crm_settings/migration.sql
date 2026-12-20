-- CreateEnum
CREATE TYPE "CustomerType" AS ENUM ('INDIVIDUAL', 'LEGAL');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('UZS', 'USD');

-- DropIndex
DROP INDEX "contracts_number_key";

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN     "currency" "Currency" NOT NULL DEFAULT 'UZS',
ADD COLUMN     "discount_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "exchange_rate" DECIMAL(14,2),
ADD COLUMN     "first_payment_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "monthly_amount" DECIMAL(18,2),
ADD COLUMN     "penalty_grace_days" INTEGER,
ADD COLUMN     "penalty_max_percent" DECIMAL(7,2),
ADD COLUMN     "penalty_rate_per_day" DECIMAL(7,4),
ADD COLUMN     "price_per_m2" DECIMAL(18,2),
ADD COLUMN     "total_amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "bank_account" TEXT,
ADD COLUMN     "bank_mfo" TEXT,
ADD COLUMN     "bank_name" TEXT,
ADD COLUMN     "director_name" TEXT,
ADD COLUMN     "extra_phones" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "inn" TEXT,
ADD COLUMN     "passport_expires_at" TIMESTAMP(3),
ADD COLUMN     "type" "CustomerType" NOT NULL DEFAULT 'INDIVIDUAL';

-- AlterTable
ALTER TABLE "payment_schedule_items" ADD COLUMN     "amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "project_crm_settings" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "contract_number_prefix" TEXT,
    "contract_number_next" INTEGER NOT NULL DEFAULT 1,
    "contract_number_pad" INTEGER NOT NULL DEFAULT 0,
    "default_currency" "Currency" NOT NULL DEFAULT 'UZS',
    "usd_rate" DECIMAL(14,2),
    "penalty_rate_per_day" DECIMAL(7,4),
    "penalty_grace_days" INTEGER NOT NULL DEFAULT 0,
    "penalty_max_percent" DECIMAL(7,2),
    "booking_default_days" INTEGER NOT NULL DEFAULT 3,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_crm_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_crm_settings_project_id_key" ON "project_crm_settings"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "contracts_project_id_number_key" ON "contracts"("project_id", "number");

-- AddForeignKey
ALTER TABLE "project_crm_settings" ADD CONSTRAINT "project_crm_settings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill: существующие договоры — в сумах, суммы в валюте договора = суммам в UZS
UPDATE "contracts"
SET "total_amount" = "total_price_uzs",
    "first_payment_amount" = "first_payment_uzs",
    "monthly_amount" = "monthly_amount_uzs";

UPDATE "payment_schedule_items" SET "amount" = "amount_uzs";
