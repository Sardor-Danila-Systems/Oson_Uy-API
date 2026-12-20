import { Prisma, PrismaClient } from '@prisma/client';
import { dec } from '../common/money';

type Decimal = Prisma.Decimal;
type Db = Prisma.TransactionClient | PrismaClient;

export interface AllocPayment {
  id: number;
  /** Зачтено в договор, в валюте договора (возврат — отрицательный). */
  contractAmount: Decimal;
  paidAt: Date;
}

export interface AllocItem {
  id: number;
  amount: Decimal;
  sortOrder: number;
  dueDate: Date;
}

export interface ItemAllocation {
  id: number;
  paidAmount: Decimal;
  isPaid: boolean;
  /** Дата платежа, которым строка закрыта полностью. */
  paidAt: Date | null;
  /** Платёж, закрывший строку (или последний, частично её покрывший). */
  paymentId: number | null;
}

export interface AllocationResult {
  /** Сколько всего зачтено в договор (не меньше нуля). */
  totalPaid: Decimal;
  /** Сколько из этого покрыло первоначальный взнос. */
  depositPaid: Decimal;
  items: ItemAllocation[];
}

const ZERO = dec(0);
const min = (a: Decimal, b: Decimal) => (a.lt(b) ? a : b);
const max = (a: Decimal, b: Decimal) => (a.gt(b) ? a : b);

/**
 * Распределение оплат по договору (FIFO): деньги сначала закрывают
 * первоначальный взнос, затем строки графика по порядку. Каждая строка
 * может быть оплачена частично. Результат зависит только от входных данных,
 * поэтому его можно пересчитывать после любой правки платежей или графика.
 */
export function allocatePayments(
  firstPayment: Decimal,
  items: AllocItem[],
  payments: AllocPayment[],
): AllocationResult {
  const pays = [...payments].sort(
    (a, b) => a.paidAt.getTime() - b.paidAt.getTime() || a.id - b.id,
  );
  // Нарастающий итог после каждого платежа
  const cumulative: Decimal[] = [];
  let running = ZERO;
  for (const p of pays) {
    running = running.add(p.contractAmount);
    cumulative.push(running);
  }
  const net = max(running, ZERO);

  const ordered = [...items].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      a.dueDate.getTime() - b.dueDate.getTime() ||
      a.id - b.id,
  );

  const deposit = max(firstPayment, ZERO);
  const depositPaid = min(net, deposit);
  let start = deposit;
  const result: ItemAllocation[] = [];

  for (const item of ordered) {
    const amount = max(item.amount, ZERO);
    const end = start.add(amount);
    const paidAmount = min(max(net.sub(start), ZERO), amount);
    const isPaid = net.gte(end) && (amount.gt(0) || net.gt(start));

    let paymentIdx = -1;
    if (isPaid) {
      // первый платёж, после которого итог дошёл до конца строки
      paymentIdx = cumulative.findIndex((c) => c.gte(end));
    } else if (paidAmount.gt(0)) {
      // последний платёж, который заходил в эту строку
      for (let k = cumulative.length - 1; k >= 0; k--) {
        const prev = k > 0 ? cumulative[k - 1] : ZERO;
        if (cumulative[k].gt(start) && prev.lt(end)) {
          paymentIdx = k;
          break;
        }
      }
    }
    const pay = paymentIdx >= 0 ? pays[paymentIdx] : null;
    result.push({
      id: item.id,
      paidAmount,
      isPaid,
      paidAt: isPaid && pay ? pay.paidAt : null,
      paymentId: pay ? pay.id : null,
    });
    start = end;
  }

  return { totalPaid: net, depositPaid, items: result };
}

/**
 * Пересчитать распределение оплат договора и сохранить изменения в графике.
 * Возвращает число изменённых строк графика.
 */
export async function reallocateContract(
  db: Db,
  contractId: number,
): Promise<{ changed: number; totalPaid: Decimal }> {
  const contract = await db.contract.findUnique({
    where: { id: contractId },
    select: {
      firstPaymentAmount: true,
      payments: { select: { id: true, contractAmount: true, paidAt: true } },
      paymentSchedule: {
        select: {
          id: true,
          amount: true,
          sortOrder: true,
          dueDate: true,
          paidAmount: true,
          isPaid: true,
          paidAt: true,
          paymentId: true,
        },
      },
    },
  });
  if (!contract) return { changed: 0, totalPaid: ZERO };

  const alloc = allocatePayments(
    contract.firstPaymentAmount,
    contract.paymentSchedule,
    contract.payments,
  );
  const before = new Map(contract.paymentSchedule.map((i) => [i.id, i]));
  let changed = 0;
  for (const a of alloc.items) {
    const b = before.get(a.id);
    const same =
      b.paidAmount.equals(a.paidAmount) &&
      b.isPaid === a.isPaid &&
      (b.paidAt?.getTime() ?? null) === (a.paidAt?.getTime() ?? null) &&
      b.paymentId === a.paymentId;
    if (same) continue;
    changed++;
    await db.paymentScheduleItem.update({
      where: { id: a.id },
      data: {
        paidAmount: a.paidAmount,
        isPaid: a.isPaid,
        paidAt: a.paidAt,
        paymentId: a.paymentId,
      },
    });
  }
  return { changed, totalPaid: alloc.totalPaid };
}
