-- Импорт из Uysot: ссылка на исходную запись, чтобы повторный импорт мог
-- найти и заменить ранее импортированные данные. Только новые nullable-колонки.

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "external_ref" TEXT;

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "external_ref" TEXT;

-- AlterTable
ALTER TABLE "customer_payments" ADD COLUMN     "external_ref" TEXT;

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN     "external_ref" TEXT;

-- CreateIndex
CREATE INDEX "bookings_external_ref_idx" ON "bookings"("external_ref");

-- CreateIndex
CREATE INDEX "customers_external_ref_idx" ON "customers"("external_ref");

-- CreateIndex
CREATE INDEX "customer_payments_external_ref_idx" ON "customer_payments"("external_ref");

-- CreateIndex
CREATE INDEX "contracts_external_ref_idx" ON "contracts"("external_ref");

