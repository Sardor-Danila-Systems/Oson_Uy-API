/**
 * Пересчёт распределения оплат по графику (FIFO) для уже существующих договоров.
 *
 * Раньше один платёж закрывал ровно одну строку графика независимо от суммы,
 * поэтому отметки «оплачено» и долги по старым договорам могут быть неверны.
 * Скрипт сначала показывает отчёт «до/после» и ничего не меняет; с --apply
 * сохраняет новое распределение.
 *
 *   npm run payments:reallocate                       # отчёт по всем проектам
 *   npm run payments:reallocate -- --project 12       # один проект
 *   npm run payments:reallocate -- --csv report.csv   # отчёт в CSV
 *   npm run payments:reallocate -- --apply            # сохранить
 */
import { writeFileSync } from 'fs';
import { PrismaClient } from '@prisma/client';
import {
  allocatePayments,
  reallocateContract,
} from '../contracts/payment-allocation';
import { contractFinance } from '../contracts/contract-finance';

interface Row {
  projectId: number;
  contractId: number;
  number: string;
  status: string;
  currency: string;
  paidItemsBefore: number;
  paidItemsAfter: number;
  partialItemsAfter: number;
  overdueUzsBefore: bigint;
  overdueUzsAfter: bigint;
  statusHint: string;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const fmt = (v: bigint) => Number(v).toLocaleString('ru-RU');

async function main() {
  const apply = process.argv.includes('--apply');
  const projectArg = arg('--project');
  const csvPath = arg('--csv');
  const projectId = projectArg ? Number(projectArg) : undefined;
  const now = new Date();

  const prisma = new PrismaClient();
  try {
    const contracts = await prisma.contract.findMany({
      where: projectId ? { projectId } : {},
      orderBy: [{ projectId: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        projectId: true,
        number: true,
        status: true,
        currency: true,
        exchangeRate: true,
        totalAmount: true,
        firstPaymentAmount: true,
        contractDate: true,
        payments: {
          select: {
            id: true,
            amountUzs: true,
            contractAmount: true,
            paidAt: true,
          },
        },
        paymentSchedule: {
          select: {
            id: true,
            amount: true,
            sortOrder: true,
            dueDate: true,
            paidAmount: true,
            isPaid: true,
          },
        },
      },
    });

    const rows: Row[] = [];
    for (const c of contracts) {
      const before = contractFinance(
        { ...c, schedule: c.paymentSchedule },
        now,
      );
      const alloc = allocatePayments(
        c.firstPaymentAmount,
        c.paymentSchedule,
        c.payments,
      );
      const byId = new Map(alloc.items.map((a) => [a.id, a]));
      const afterSchedule = c.paymentSchedule.map((i) => ({
        ...i,
        paidAmount: byId.get(i.id).paidAmount,
      }));
      const after = contractFinance({ ...c, schedule: afterSchedule }, now);

      const paidItemsBefore = c.paymentSchedule.filter((i) => i.isPaid).length;
      const paidItemsAfter = alloc.items.filter((i) => i.isPaid).length;
      const partialItemsAfter = alloc.items.filter(
        (i) => !i.isPaid && i.paidAmount.gt(0),
      ).length;
      const changed = c.paymentSchedule.some((i) => {
        const a = byId.get(i.id);
        return !i.paidAmount.equals(a.paidAmount) || i.isPaid !== a.isPaid;
      });

      const fullyPaid =
        c.totalAmount.gt(0) && alloc.totalPaid.gte(c.totalAmount);
      const statusHint =
        fullyPaid && (c.status === 'ACTIVE' || c.status === 'BOOKED')
          ? 'оплачен полностью, но статус не «Завершён»'
          : !fullyPaid && c.status === 'COMPLETED'
            ? 'статус «Завершён», но оплачен не полностью'
            : '';

      if (changed || statusHint) {
        rows.push({
          projectId: c.projectId,
          contractId: c.id,
          number: c.number,
          status: c.status,
          currency: c.currency,
          paidItemsBefore,
          paidItemsAfter,
          partialItemsAfter,
          overdueUzsBefore: before.overdueUzs,
          overdueUzsAfter: after.overdueUzs,
          statusHint,
        });
      }

      if (apply && changed) {
        await prisma.$transaction((tx) => reallocateContract(tx, c.id));
      }
    }

    // ── Отчёт ─────────────────────────────────────────────────────────────
    console.log(
      `Договоров проверено: ${contracts.length}${projectId ? ` (проект ${projectId})` : ''}`,
    );
    console.log(`С изменениями или замечаниями: ${rows.length}`);
    const byProject = new Map<
      number,
      { before: bigint; after: bigint; n: number }
    >();
    for (const r of rows) {
      const p = byProject.get(r.projectId) ?? { before: 0n, after: 0n, n: 0 };
      p.before += r.overdueUzsBefore;
      p.after += r.overdueUzsAfter;
      p.n++;
      byProject.set(r.projectId, p);
    }
    for (const [pid, p] of byProject) {
      console.log(
        `  проект ${pid}: договоров ${p.n}, просрочка ${fmt(p.before)} → ${fmt(p.after)} сум`,
      );
    }
    for (const r of rows.slice(0, 50)) {
      console.log(
        `  №${r.number} (${r.currency}): оплаченных строк ${r.paidItemsBefore} → ${r.paidItemsAfter}` +
          (r.partialItemsAfter ? `, частично ${r.partialItemsAfter}` : '') +
          `; просрочка ${fmt(r.overdueUzsBefore)} → ${fmt(r.overdueUzsAfter)} сум` +
          (r.statusHint ? `; ${r.statusHint}` : ''),
      );
    }
    if (rows.length > 50)
      console.log(`  … ещё ${rows.length - 50}, полный список — с --csv`);

    if (csvPath) {
      const header =
        'project_id;contract_id;number;status;currency;paid_items_before;paid_items_after;partial_items_after;overdue_uzs_before;overdue_uzs_after;note';
      const lines = rows.map((r) =>
        [
          r.projectId,
          r.contractId,
          r.number,
          r.status,
          r.currency,
          r.paidItemsBefore,
          r.paidItemsAfter,
          r.partialItemsAfter,
          r.overdueUzsBefore,
          r.overdueUzsAfter,
          r.statusHint,
        ].join(';'),
      );
      writeFileSync(csvPath, [header, ...lines].join('\n') + '\n', 'utf8');
      console.log(`CSV: ${csvPath}`);
    }

    console.log(
      apply
        ? 'Изменения сохранены. Статусы договоров не менялись — проверьте замечания вручную.'
        : 'Это отчёт, база не изменена. Для сохранения запустите с --apply.',
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
