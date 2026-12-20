import { LoadedExports } from './load';
import { Plan } from './plan';
import { Check, fmtNum, Mismatch, Reconciliation } from './reconcile';
import { ApplyResult } from './apply';

/**
 * Отчёт импорта в Markdown. Без паспортов и телефонов: только количества,
 * суммы и номера договоров, чтобы отчёт можно было переслать команде.
 */

const table = (head: string[], rows: string[][]) =>
  [
    `| ${head.join(' | ')} |`,
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

const checkRows = (checks: Check[]) =>
  checks.map((c) => [
    c.name,
    fmtNum(c.uysot),
    fmtNum(c.oson),
    c.ok ? '✅' : '❌',
  ]);

const mismatchRows = (list: Mismatch[], limit = 30) =>
  list
    .slice(0, limit)
    .map((m) => [
      m.number,
      m.uid,
      `${fmtNum(m.uysot)} ${m.currency}`,
      `${fmtNum(m.oson)} ${m.currency}`,
    ]);

export function renderReport(args: {
  ex: LoadedExports;
  plan: Plan;
  rec: Reconciliation;
  projects: Map<string, number>;
  leadsProjectId: number;
  usdRate: number;
  asOf: Date;
  applied: ApplyResult | null;
  dbChecks: Check[];
  mode: string;
}): string {
  const { ex, plan, rec, applied } = args;
  const out: string[] = [];
  const failed =
    rec.checks.filter((c) => !c.ok).length +
    args.dbChecks.filter((c) => !c.ok).length;
  out.push(`# Импорт из Uysot — ${args.mode}`);
  out.push('');
  out.push(
    `Сверка: ${failed ? `**${failed} расхождений**` : '**все итоги сходятся**'}. ` +
      `Курс по умолчанию ${fmtNum(args.usdRate)} сум/USD, просрочка на ${args.asOf.toISOString().slice(0, 10)}.`,
  );
  out.push('');

  out.push('## Файлы');
  out.push(
    table(
      ['Файл', 'Что это', 'Строк'],
      ex.files.map((f) => [f.file, f.kind ?? 'не узнан', String(f.rows)]),
    ),
  );
  out.push('');

  out.push('## Куда загружаем');
  out.push(
    table(
      ['ЖК в Uysot', 'Проект Oson Uy'],
      [...args.projects].map(([k, v]) => [k, String(v)]),
    ),
  );
  out.push(
    `Клиенты без договоров, броней и платежей — в проект ${args.leadsProjectId}.`,
  );
  out.push('');

  const byProject = (list: { projectId: number }[]) =>
    [...args.projects.values()]
      .map((id) => `${id}: ${list.filter((x) => x.projectId === id).length}`)
      .join(', ');
  out.push('## Что будет создано');
  out.push(
    table(
      ['Что', 'Всего', 'По проектам'],
      [
        [
          'Квартиры',
          String(plan.apartments.length),
          byProject(plan.apartments),
        ],
        ['Клиенты', String(plan.customers.length), byProject(plan.customers)],
        ['Договоры', String(plan.contracts.length), byProject(plan.contracts)],
        [
          'Строки графиков',
          String(plan.contracts.reduce((s, c) => s + c.schedule.length, 0)),
          '',
        ],
        ['Платежи', String(plan.payments.length), byProject(plan.payments)],
        ['Брони', String(plan.bookings.length), byProject(plan.bookings)],
      ],
    ),
  );
  const statuses = new Map<string, number>();
  for (const a of plan.apartments)
    statuses.set(a.status, (statuses.get(a.status) ?? 0) + 1);
  out.push('');
  out.push(
    `Статусы квартир: ${[...statuses].map(([k, v]) => `${k} ${v}`).join(', ')}.`,
  );
  const merged =
    ex.clients.length - new Set(plan.customers.map((c) => c.clientId)).size;
  if (merged > 0) {
    out.push(
      `Клиентов в списке Uysot ${ex.clients.length}; повторы с тем же именем и телефоном объединены, клиентов из договоров без карточки добавлено — итого уникальных ${new Set(plan.customers.map((c) => c.clientId)).size}.`,
    );
  }
  const renamed = plan.contracts.filter((c) => c.number !== c.uysotNumber);
  if (renamed.length) {
    out.push('');
    out.push(
      `Номера договоров: в Uysot номер повторяется в разных блоках и после расторжения, а в Oson Uy он уникален. ` +
        `У ${renamed.length} договоров к номеру добавлен блок или пометка, например: ` +
        renamed
          .slice(0, 5)
          .map((c) => `${c.uysotNumber} → «${c.number}»`)
          .join(', ') +
        '.',
    );
  }
  const noSchedule = plan.contracts.filter(
    (c) =>
      c.status === 'ACTIVE' &&
      c.paymentMethod === 'INSTALLMENT' &&
      !c.hasSchedule,
  );
  if (noSchedule.length) {
    out.push('');
    out.push(
      `**Графики платежей:** нет у ${noSchedule.length} действующих договоров в рассрочке.`,
    );
  }
  out.push('');

  out.push('## Сверка с Uysot');
  out.push(
    table(['Показатель', 'Uysot', 'Oson Uy', ''], checkRows(rec.checks)),
  );
  out.push('');
  if (rec.paidMismatches.length) {
    out.push(
      `### Оплачено по договору не совпадает (${rec.paidMismatches.length})`,
    );
    out.push(
      table(
        ['Договор', 'Номер платежа', 'Uysot', 'Oson Uy'],
        mismatchRows(rec.paidMismatches),
      ),
    );
    out.push('');
  }
  if (rec.overdueCompared) {
    out.push(
      `### Просрочка: сравнено ${rec.overdueCompared} действующих договоров с графиком, расхождений ${rec.overdueMismatches.length}`,
    );
    if (rec.overdueMismatches.length) {
      out.push(
        table(
          ['Договор', 'Номер платежа', 'Uysot', 'Oson Uy'],
          mismatchRows(rec.overdueMismatches),
        ),
      );
    }
    out.push('');
  }
  const balanceDiff = plan.balances.filter(
    (b) => Math.abs(b.uysot - b.planned) > 0.5,
  );
  if (balanceDiff.length) {
    out.push(`### Баланс клиента не совпадает (${balanceDiff.length})`);
    out.push(
      table(
        ['Клиент', 'Uysot', 'Oson Uy'],
        balanceDiff
          .slice(0, 30)
          .map((b) => [
            b.clientName,
            `${fmtNum(b.uysot)} ${b.currency}`,
            `${fmtNum(b.planned)} ${b.currency}`,
          ]),
      ),
    );
    out.push('');
  }

  if (applied) {
    out.push('## Записано в базу');
    out.push(
      `Проекты ${applied.projectIds.join(', ')}. Удалено прежних данных Uysot: договоров ${applied.deleted.contracts}, клиентов ${applied.deleted.customers}, платежей ${applied.deleted.payments}, броней ${applied.deleted.bookings}. ` +
        `Квартир создано ${applied.apartments.created}, обновлено ${applied.apartments.updated}` +
        (applied.apartments.keptPublic
          ? `, оставлено как на сайте ${applied.apartments.keptPublic}`
          : '') +
        `; клиентов ${applied.customers}, договоров ${applied.contracts}, платежей ${applied.payments}, строк графика ${applied.scheduleItems}, броней ${applied.bookings}.`,
    );
    out.push('');
    out.push(
      table(['Показатель', 'План', 'База', ''], checkRows(args.dbChecks)),
    );
    out.push('');
  }

  if (plan.warnings.length) {
    out.push(`## Предупреждения (${plan.warnings.length})`);
    for (const w of plan.warnings.slice(0, 100)) out.push(`- ${w}`);
    if (plan.warnings.length > 100)
      out.push(`- … и ещё ${plan.warnings.length - 100}`);
    out.push('');
  }
  if (plan.skipped.length) {
    out.push(`## Пропущено (${plan.skipped.length})`);
    for (const s of plan.skipped.slice(0, 100))
      out.push(`- ${s.what}: ${s.reason}`);
    out.push('');
  }
  return out.join('\n');
}
