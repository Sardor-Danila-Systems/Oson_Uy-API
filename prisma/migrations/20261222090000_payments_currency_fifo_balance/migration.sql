-- Платежи: валюта платежа, курс, сумма зачёта в договор, зачисление переплаты на баланс.
-- График: сколько покрыто платежами (распределение FIFO).

-- AlterEnum
ALTER TYPE "CustomerPaymentType" ADD VALUE 'BALANCE';

-- AlterEnum (PostgreSQL 12+ допускает несколько ADD VALUE в одной миграции)
ALTER TYPE "PayMethod" ADD VALUE 'TERMINAL';
ALTER TYPE "PayMethod" ADD VALUE 'BALANCE';

-- AlterTable: новые NOT NULL-колонки добавляем с временным DEFAULT, заполняем, затем снимаем DEFAULT
ALTER TABLE "customer_payments" ADD COLUMN     "amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "balance_source_id" INTEGER,
ADD COLUMN     "contract_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "currency" "Currency" NOT NULL DEFAULT 'UZS',
ADD COLUMN     "exchange_rate" DECIMAL(14,2);

-- Все существующие платежи были в сумах
UPDATE "customer_payments" SET "amount" = "amount_uzs";

-- Зачёт в договор: в валюте договора (для USD-договоров — по курсу договора)
UPDATE "customer_payments" p
SET "contract_amount" = CASE
        WHEN c."currency" = 'USD' AND c."exchange_rate" > 0
            THEN ROUND(p."amount_uzs" / c."exchange_rate", 2)
        ELSE p."amount_uzs"
    END,
    "exchange_rate" = CASE WHEN c."currency" = 'USD' THEN c."exchange_rate" ELSE NULL END
FROM "contracts" c
WHERE p."contract_id" = c."id";

ALTER TABLE "customer_payments" ALTER COLUMN "amount" DROP DEFAULT,
ALTER COLUMN "contract_amount" DROP DEFAULT;

-- AlterTable
ALTER TABLE "payment_schedule_items" ADD COLUMN     "paid_amount" DECIMAL(18,2) NOT NULL DEFAULT 0;

-- Отметки «оплачено» пока переносим как есть; пересчёт по FIFO — скриптом
-- npm run payments:reallocate (сначала отчёт, потом --apply)
UPDATE "payment_schedule_items" SET "paid_amount" = "amount" WHERE "is_paid";

-- CreateIndex
CREATE INDEX "customer_payments_balance_source_id_idx" ON "customer_payments"("balance_source_id");

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_balance_source_id_fkey" FOREIGN KEY ("balance_source_id") REFERENCES "customer_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
