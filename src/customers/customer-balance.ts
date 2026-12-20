import { Currency, Prisma, PrismaClient } from '@prisma/client';
import { dec } from '../common/money';

type Db = Prisma.TransactionClient | PrismaClient;
export type Balance = Record<Currency, Prisma.Decimal>;

/**
 * Баланс клиента по валютам.
 * Приход: записи с типом BALANCE (переплата по договору или аванс без договора).
 * Расход: оплаты способом BALANCE (списание в договор). Возврат по договору
 * «на баланс» — это отрицательный платёж способом BALANCE, он увеличивает баланс.
 */
export async function customerBalance(
  db: Db,
  customerId: number,
): Promise<Balance> {
  const [credits, debits] = await Promise.all([
    db.customerPayment.groupBy({
      by: ['currency'],
      where: { customerId, type: 'BALANCE' },
      _sum: { amount: true },
    }),
    db.customerPayment.groupBy({
      by: ['currency'],
      where: { customerId, method: 'BALANCE', type: { not: 'BALANCE' } },
      _sum: { amount: true },
    }),
  ]);
  const out: Balance = { UZS: dec(0), USD: dec(0) };
  for (const c of credits)
    out[c.currency] = out[c.currency].add(c._sum.amount ?? 0);
  for (const d of debits)
    out[d.currency] = out[d.currency].sub(d._sum.amount ?? 0);
  return out;
}

/** Балансы сразу для списка клиентов (только ненулевые). */
export async function customerBalances(
  db: Db,
  customerIds: number[],
): Promise<Map<number, Balance>> {
  const map = new Map<number, Balance>();
  if (!customerIds.length) return map;
  const [credits, debits] = await Promise.all([
    db.customerPayment.groupBy({
      by: ['customerId', 'currency'],
      where: { customerId: { in: customerIds }, type: 'BALANCE' },
      _sum: { amount: true },
    }),
    db.customerPayment.groupBy({
      by: ['customerId', 'currency'],
      where: {
        customerId: { in: customerIds },
        method: 'BALANCE',
        type: { not: 'BALANCE' },
      },
      _sum: { amount: true },
    }),
  ]);
  const get = (id: number) => {
    let b = map.get(id);
    if (!b) {
      b = { UZS: dec(0), USD: dec(0) };
      map.set(id, b);
    }
    return b;
  };
  for (const c of credits) {
    const b = get(c.customerId);
    b[c.currency] = b[c.currency].add(c._sum.amount ?? 0);
  }
  for (const d of debits) {
    const b = get(d.customerId);
    b[d.currency] = b[d.currency].sub(d._sum.amount ?? 0);
  }
  return map;
}
