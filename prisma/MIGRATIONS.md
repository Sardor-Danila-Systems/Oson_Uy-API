# Миграции базы данных

С декабря 2026 история миграций начинается с одной базовой миграции `0_baseline`.
Она собрана из `schema.prisma` командой
`prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script`.

## Почему так

Старые миграции из `prisma/migrations` не воспроизводились на пустой базе
(`20260427190000_production_readiness_reconcile` повторно создаёт `developers`),
а таблиц договоров, графиков, шаблонов, расходов, переводов, журнала и 3D в них не было:
прод-база обновлялась через `prisma db push`. Без единой точки отсчёта
`prisma migrate deploy` не может безопасно выкатывать новые изменения схемы.

## Перевод прод-базы на baseline (один раз)

1. Убедиться, что схема прода совпадает с `schema.prisma` (команда только читает базу):

   ```bash
   DATABASE_URL="<прод>" npx prisma migrate diff \
     --from-url "$DATABASE_URL" \
     --to-schema-datamodel prisma/schema.prisma \
     --script
   ```

   Ожидаемый вывод — пустой скрипт (`-- This is an empty migration.`).
   Если в выводе есть SQL, прод отличается от репозитория: ничего не применять,
   сначала разобраться с различиями.

2. Отметить baseline как уже применённую (таблицы на проде уже есть, SQL не выполняется):

   ```bash
   DATABASE_URL="<прод>" npx prisma migrate resolve --applied 0_baseline
   ```

   Старые записи в `_prisma_migrations` остаются и ничему не мешают.

3. Проверить: `npx prisma migrate status` должен показать, что неприменённых миграций нет.

## Новые изменения схемы

- Локально: `npx prisma migrate dev --name <что_меняем>` создаёт папку миграции, её коммитим вместе с кодом.
- На проде: `npx prisma migrate deploy`. Рекомендуется Pre-Deploy Command на Render
  (`npx prisma migrate deploy`): миграция выполняется до переключения на новую версию,
  а при ошибке деплой останавливается и работает старая версия.
- `prisma db push` на проде больше не использовать: он меняет схему мимо истории миграций.

## Новая среда (staging, локально)

```bash
DATABASE_URL="<новая база>" npx prisma migrate deploy
```
