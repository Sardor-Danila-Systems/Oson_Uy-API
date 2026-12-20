/**
 * Импорт данных из Uysot (app.uysot.uz) по Excel-выгрузкам.
 *
 * Положите в одну папку выгрузки Uysot (имена файлов не важны, тип узнаётся
 * по колонкам): «Список квартир», «Клиенты», «Договоры» (таблица),
 * «Платежи договора», «Платежи», «Бронирования», по желанию «Задолженность»
 * и файл графиков платежей .json. Графиков в Excel-выгрузках Uysot нет: их
 * скачивает scripts/uysot-schedules.browser.js (запустить в консоли браузера
 * на app.uysot.uz). Выгрузки содержат паспортные данные — не кладите их
 * в репозиторий.
 *
 *   npm run import:uysot -- --dir ./uysot-export \
 *     --project "Avenue Plaza=12" --project "Marg'ilon Plaza=13"      # отчёт, база не меняется
 *   npm run import:uysot -- … --apply                                  # записать
 *   npm run import:uysot -- … --apply --replace                        # заменить прежний импорт
 *   npm run import:uysot -- … --apply --hidden                         # пробно: новые квартиры скрыты с сайта
 *
 * Пробный импорт (--hidden) не трогает то, что видят покупатели: новые квартиры
 * помечаются «скрыто с сайта», уже показанные квартиры не меняются. Чтобы
 * открыть данные на сайте после перехода:
 *   UPDATE apartments SET hidden_from_catalog = false WHERE project_id IN (…);
 *   UPDATE projects   SET hidden_from_catalog = false WHERE id IN (…);
 *
 * Параметры:
 *   --leads-project <id>     куда положить клиентов без договоров (по умолчанию первый проект)
 *   --usd-rate <число>       курс по умолчанию (по умолчанию — курс последнего платежа Uysot)
 *   --booking-days <n>       сколько дней оставить действующим броням (14)
 *   --as-of <ГГГГ-ММ-ДД>     дата сверки просрочки с выгрузкой «Задолженность» (сегодня)
 *   --block-alias "ЖК|блок=новый блок"   замена переименованного блока
 *   --developer <id>         кто импортирует (журнал изменений)
 *   --report <файл.md>       куда сохранить отчёт (uysot-import-report.md)
 *   --allow-missing-schedules  записать, даже если у договоров в рассрочке нет графиков
 */
import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';
import { applyPlan, ApplyResult } from '../uysot-import/apply';
import { loadExports } from '../uysot-import/load';
import { normName } from '../uysot-import/parse';
import { buildPlan } from '../uysot-import/plan';
import { Check, reconcileDb, reconcilePlan } from '../uysot-import/reconcile';
import { renderReport } from '../uysot-import/report';

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => {
    if (a === name && process.argv[i + 1] !== undefined)
      out.push(process.argv[i + 1]);
  });
  return out;
}
const arg = (name: string) => args(name)[0];
const flag = (name: string) => process.argv.includes(name);

function fail(message: string): never {
  console.error(`Ошибка: ${message}`);
  process.exit(1);
}

async function main() {
  const dir = arg('--dir') ?? fail('укажите папку с выгрузками: --dir <папка>');
  const projects = new Map<string, number>();
  for (const p of args('--project')) {
    const i = p.lastIndexOf('=');
    const id = Number(p.slice(i + 1));
    if (i <= 0 || !Number.isInteger(id))
      fail(`--project "${p}": ожидается "Название ЖК=<id проекта>"`);
    projects.set(p.slice(0, i).trim(), id);
  }
  if (!projects.size)
    fail('укажите проекты: --project "Avenue Plaza=12" (по одному на ЖК)');
  const blockAliases = new Map<string, string>();
  for (const a of args('--block-alias')) {
    const i = a.lastIndexOf('=');
    if (i <= 0) fail(`--block-alias "${a}": ожидается "ЖК|блок=новый блок"`);
    blockAliases.set(a.slice(0, i).trim(), a.slice(i + 1).trim());
  }
  const apply = flag('--apply');
  const replace = flag('--replace');
  const hidden = flag('--hidden');
  const developerId = arg('--developer') ? Number(arg('--developer')) : null;
  const reportPath = arg('--report') ?? 'uysot-import-report.md';
  const asOf = arg('--as-of')
    ? new Date(`${arg('--as-of')}T23:59:59+05:00`)
    : new Date();
  const bookingDays = Number(arg('--booking-days') ?? 14);
  const now = new Date();

  console.log(`Читаю выгрузки из ${dir}…`);
  const ex = await loadExports(dir);
  for (const f of ex.files)
    console.log(`  ${f.file}: ${f.kind ?? 'не узнан'}, строк ${f.rows}`);

  const lastRate = [...ex.payments]
    .filter((p) => p.rate > 100)
    .sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime())[0]?.rate;
  const usdRate = Number(arg('--usd-rate') ?? lastRate ?? 0);
  if (!(usdRate > 0))
    fail('не удалось определить курс USD: укажите --usd-rate');

  const prisma = new PrismaClient();
  try {
    // Ответственные из Uysot сопоставляются с участниками проектов по имени
    const members = await prisma.projectMember.findMany({
      where: { projectId: { in: [...projects.values()] } },
      select: { developer: { select: { id: true, name: true } } },
    });
    const owners = await prisma.project.findMany({
      where: { id: { in: [...projects.values()] } },
      select: { developer: { select: { id: true, name: true } } },
    });
    const managers = new Map<string, number>();
    for (const m of [...members, ...owners])
      managers.set(normName(m.developer.name), m.developer.id);

    const leadsProjectId = Number(
      arg('--leads-project') ?? [...projects.values()][0],
    );
    const plan = buildPlan({
      ...ex,
      projects,
      leadsProjectId,
      usdRate,
      now,
      bookingDays,
      managers,
      blockAliases,
    });
    plan.warnings.unshift(...ex.scheduleIssues);
    const rec = reconcilePlan(ex, plan, asOf);

    // Какие квартиры из выгрузки уже есть в проектах (совпадение по блоку и номеру)
    const existingUnits = await prisma.apartmentUnit.findMany({
      where: { projectId: { in: [...projects.values()] } },
      select: {
        projectId: true,
        sectionKey: true,
        number: true,
        hiddenFromCatalog: true,
      },
    });
    const existingByLoc = new Map(
      existingUnits.map((u) => [
        `${u.projectId}|${u.sectionKey}|${u.number}`,
        u,
      ]),
    );
    const matched = plan.apartments
      .map((a) =>
        existingByLoc.get(`${a.projectId}|${a.sectionKey}|${a.number}`),
      )
      .filter((u) => u !== undefined);
    console.log(
      `Квартир уже в проектах: ${existingUnits.length}; совпадают с выгрузкой: ${matched.length}` +
        ` (из них на сайте: ${matched.filter((u) => !u.hiddenFromCatalog).length}).`,
    );

    const noSchedule = plan.contracts.filter(
      (c) =>
        c.status === 'ACTIVE' &&
        c.paymentMethod === 'INSTALLMENT' &&
        !c.hasSchedule,
    ).length;
    let applied: ApplyResult | null = null;
    let dbChecks: Check[] = [];
    if (apply) {
      if (noSchedule && !flag('--allow-missing-schedules')) {
        fail(
          `у ${noSchedule} действующих договоров в рассрочке нет графика платежей. ` +
            'Добавьте файл графиков в папку или запустите с --allow-missing-schedules.',
        );
      }
      console.log('Записываю в базу…');
      applied = await applyPlan(prisma, plan, { replace, developerId, hidden });
      dbChecks = await reconcileDb(prisma, plan, applied.projectIds);
    }

    const report = renderReport({
      ex,
      plan,
      rec,
      projects,
      leadsProjectId,
      usdRate,
      asOf,
      applied,
      dbChecks,
      mode: applied ? 'записано в базу' : 'проверка без записи',
    });
    writeFileSync(reportPath, report);

    const failed = [...rec.checks, ...dbChecks].filter((c) => !c.ok);
    console.log(
      `Квартир ${plan.apartments.length}, клиентов ${plan.customers.length}, договоров ${plan.contracts.length}, ` +
        `платежей ${plan.payments.length}, броней ${plan.bookings.length}. Предупреждений ${plan.warnings.length}.`,
    );
    for (const c of failed)
      console.log(`  ❌ ${c.name}: Uysot ${c.uysot}, Oson Uy ${c.oson}`);
    console.log(
      failed.length ? `Расхождений: ${failed.length}` : 'Итоги сходятся.',
    );
    console.log(
      applied
        ? 'Готово, данные записаны.'
        : 'База не изменена. Для записи добавьте --apply.',
    );
    console.log(`Отчёт: ${reportPath}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
