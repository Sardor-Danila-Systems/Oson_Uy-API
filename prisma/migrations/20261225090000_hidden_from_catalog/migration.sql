-- Скрытие проектов и квартир с публичного сайта (пробный импорт из Uysot)
ALTER TABLE "projects" ADD COLUMN "hidden_from_catalog" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "apartments" ADD COLUMN "hidden_from_catalog" BOOLEAN NOT NULL DEFAULT false;
