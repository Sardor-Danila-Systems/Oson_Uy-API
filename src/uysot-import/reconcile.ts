import { Currency, PrismaClient } from '@prisma/client';
import { contractFinance } from '../contracts/contract-finance';
import { dec } from '../common/money';
import { LoadedExports } from './load';
import { currencyTotals, num } from './parse';
import { paymentCurrency, Plan } from './plan';
import { UYSOT_REF_PREFIX } from './apply';

/**
 * Сверка: итоги Uysot (из итоговых строк выгрузок и из самих строк) против
 * плана импорта, а после записи — против базы.
 */

export interface Check {
  name: string;
  uysot: number | string;
  oson: number | string;
  ok: boolean;
}

export interface Mismatch {
  number: string;
  uid: string;
  uysot: number;
  oson: number;
  currency: Currency;
}

export interface Reconciliation {
  checks: Check[];
  paidMismatches: Mismatch[];
  overdueMismatches: Mismatch[];
  overdueCompared: number;
}

const close = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);

function check(name: string, uysot: number, oson: number, tol = 1): Check {
  return { name, uysot, oson, ok: close(uysot, oson, tol) };
}

/** Доход по кассам в сумах, как в Uysot «Платежи» (без зачислений на баланс). */
export function incomeUzs(
  payments: {
    currency: string;
    amount: number;
    amountUzs: number;
    type: string;
    method: string;
  }[],
  method?: string,
): number {
  return sum(
    payments
      .filter(
        (p) =>
          p.amount > 0 &&
          p.type !== 'BALANCE' &&
          p.method !== 'BALANCE' &&
          (!method || p.method === method),
      )
      // сумы — как есть (с тийинами), доллары — эквивалент по курсу платежа
      .map((p) => (p.currency === 'UZS' ? p.amount : p.amountUzs)),
  );
}

export function reconcilePlan(
  ex: LoadedExports,
  plan: Plan,
  asOf: Date,
): Reconciliation {
  const checks: Check[] = [];

  // Количество
  checks.push(
    check(
      'Квартир',
      ex.apartments.length,
      plan.apartments.filter((a) => !a.synthetic).length,
      0,
    ),
  );
  checks.push(
    check('Договоров', ex.contracts.length, plan.contracts.length, 0),
  );
  const uysotPayments = ex.payments.filter(
    (p) => !/отмен/i.test(p.status),
  ).length;
  checks.push(
    check('Платежей (без отменённых)', uysotPayments, plan.payments.length, 0),
  );
  checks.push(check('Броней', ex.bookings.length, plan.bookings.length, 0));

  // Договоры по статусам и валютам
  const statuses = ['Начальный', 'Активный', 'Завершенный', 'Отменено'];
  const curOf = new Map(plan.contracts.map((c) => [c.uid, c.currency]));
  for (const st of statuses) {
    for (const cur of ['UZS', 'USD'] as Currency[]) {
      const src = ex.contracts.filter(
        (c) => c.status === st && curOf.get(c.uid) === cur,
      );
      const dst = plan.contracts.filter(
        (c) => c.uysotStatus === st && c.currency === cur,
      );
      if (!src.length && !dst.length) continue;
      checks.push(
        check(
          `Договоры «${st}», ${cur}: количество`,
          src.length,
          dst.length,
          0,
        ),
      );
      checks.push(
        check(
          `Договоры «${st}», ${cur}: сумма`,
          sum(src.map((c) => c.agreedAmount)),
          sum(dst.map((c) => c.totalAmount)),
          cur === 'UZS' ? 1 : 0.01,
        ),
      );
      checks.push(
        check(
          `Договоры «${st}», ${cur}: первоначальный взнос`,
          sum(src.map((c) => c.initialPayment)),
          sum(dst.map((c) => c.firstPaymentAmount)),
          cur === 'UZS' ? 1 : 0.01,
        ),
      );
    }
  }
  // Итоговые строки выгрузки договоров: [до скидки, согласованная, скидка, взнос]
  const ct = currencyTotals(ex.tails.contracts ?? []);
  for (const cur of ['UZS', 'USD'] as Currency[]) {
    const row = ct[cur];
    if (!row) continue;
    const dst = plan.contracts.filter((c) => c.currency === cur);
    checks.push(
      check(
        `Итог выгрузки договоров ${cur}: согласованная сумма`,
        row[1] ?? 0,
        sum(dst.map((c) => c.totalAmount)),
        cur === 'UZS' ? 1 : 0.01,
      ),
    );
    checks.push(
      check(
        `Итог выгрузки договоров ${cur}: первоначальные взносы`,
        row[3] ?? 0,
        sum(dst.map((c) => c.firstPaymentAmount)),
        cur === 'UZS' ? 1 : 0.01,
      ),
    );
  }

  // Платежи: доход в сумах (как «Общий доход» в Uysot) и по способам
  // Независимо от плана: сумы как есть, доллары — по курсу платежа («Сумма обмена»)
  const srcPays = ex.payments.filter((p) => !/отмен/i.test(p.status));
  const contractCur = new Map(
    ex.contractTotals.map((t) => [t.uid, t.currency]),
  );
  const srcIncome = (pred: (m: string) => boolean) =>
    sum(
      srcPays
        .filter(
          (p) =>
            /доход/i.test(p.transaction) &&
            !/баланс/i.test(p.method) &&
            pred(p.method),
        )
        .map((p) => {
          const cur = paymentCurrency(
            p,
            contractCur.get(p.contractUid ?? '') ?? 'UZS',
          );
          return cur === 'UZS'
            ? p.amount
            : p.exchanged > 0
              ? p.exchanged
              : p.amount * p.rate;
        }),
    );
  checks.push(
    check(
      'Общий доход, сум (Uysot «Платежи»)',
      srcIncome(() => true),
      incomeUzs(plan.payments),
    ),
  );
  for (const [label, method, re] of [
    ['Наличные', 'CASH', /налич/i],
    ['Терминал (карта)', 'TERMINAL', /карт|терминал/i],
    ['Банк', 'BANK', /банк/i],
  ] as const) {
    checks.push(
      check(
        `Доход: ${label}, сум`,
        srcIncome((m) => re.test(m)),
        incomeUzs(plan.payments, method),
      ),
    );
  }
  // Итоговая строка выгрузки платежей: [предоплата, ежемесячный, доход, расход, с баланса]
  const payTail = (ex.tails.payments ?? []).filter((r) =>
    r.some((c) => typeof c === 'number'),
  );
  if (payTail.length) {
    const uzsRow = payTail[payTail.length - 1]
      .filter((c) => c !== null && c !== '')
      .map((c) => num(c));
    const uzsPays = plan.payments.filter((p) => p.currency === 'UZS');
    checks.push(
      check(
        'Итог выгрузки платежей UZS: общий доход',
        uzsRow[2] ?? 0,
        sum(
          uzsPays
            .filter(
              (p) =>
                p.amount > 0 && p.type !== 'BALANCE' && p.method !== 'BALANCE',
            )
            .map((p) => p.amount),
        ),
      ),
    );
    checks.push(
      check(
        'Итог выгрузки платежей UZS: расход',
        uzsRow[3] ?? 0,
        -sum(
          uzsPays
            .filter((p) => p.amount < 0 && p.method !== 'BALANCE')
            .map((p) => p.amount),
        ),
      ),
    );
    checks.push(
      check(
        'Итог выгрузки платежей UZS: зачислено на баланс',
        uzsRow[4] ?? 0,
        -sum(
          uzsPays
            .filter(
              (p) =>
                p.method === 'BALANCE' && p.type !== 'BALANCE' && p.amount < 0,
            )
            .map((p) => p.amount),
        ) +
          sum(
            uzsPays
              .filter((p) => p.type === 'BALANCE' && p.method === 'BALANCE')
              .map((p) => p.amount),
          ),
      ),
    );
    if (payTail.length > 1) {
      const usdRow = payTail[payTail.length - 2]
        .filter((c) => c !== null && c !== '')
        .map((c) => num(c));
      const usdPays = plan.payments.filter((p) => p.currency === 'USD');
      checks.push(
        check(
          'Итог выгрузки платежей USD: общий доход',
          usdRow[2] ?? 0,
          sum(
            usdPays
              .filter(
                (p) =>
                  p.amount > 0 &&
                  p.type !== 'BALANCE' &&
                  p.method !== 'BALANCE',
              )
              .map((p) => p.amount),
          ),
          0.01,
        ),
      );
    }
  }

  // Балансы клиентов
  const clientTail = currencyTotals(ex.tails.clients ?? []);
  checks.push(
    check(
      'Баланс клиентов, сум (итог списка клиентов)',
      clientTail.UZS?.[0] ??
        sum(
          plan.balances.filter((b) => b.currency === 'UZS').map((b) => b.uysot),
        ),
      sum(
        plan.balances.filter((b) => b.currency === 'UZS').map((b) => b.planned),
      ),
    ),
  );

  // Оплачено по каждому договору (в валюте договора) против «Платежей договора»
  const paidMismatches: Mismatch[] = [];
  const grossPaid = new Map<string, number>();
  for (const p of plan.payments) {
    if (p.contractUid && p.contractAmount > 0) {
      grossPaid.set(
        p.contractUid,
        (grossPaid.get(p.contractUid) ?? 0) + p.contractAmount,
      );
    }
  }
  const totalsByUid = new Map(ex.contractTotals.map((t) => [t.uid, t]));
  for (const c of plan.contracts) {
    const t = totalsByUid.get(c.uid);
    if (!t) continue;
    const oson = grossPaid.get(c.uid) ?? 0;
    if (!close(t.paidAmount, oson, c.currency === 'UZS' ? 1 : 0.05)) {
      paidMismatches.push({
        number: c.number,
        uid: c.uid,
        uysot: t.paidAmount,
        oson,
        currency: c.currency,
      });
    }
  }
  checks.push(
    check(
      'Договоров с расхождением оплаченной суммы',
      0,
      paidMismatches.length,
      0,
    ),
  );

  // Просрочка на дату сверки против выгрузки «Задолженность»
  const overdueMismatches: Mismatch[] = [];
  let overdueCompared = 0;
  if (ex.debts.length && plan.contracts.some((c) => c.hasSchedule)) {
    const debtByUid = new Map(ex.debts.map((x) => [x.uid, x]));
    const paysByUid = new Map<string, Plan['payments']>();
    for (const p of plan.payments) {
      if (!p.contractUid) continue;
      const list = paysByUid.get(p.contractUid) ?? [];
      list.push(p);
      paysByUid.set(p.contractUid, list);
    }
    for (const c of plan.contracts) {
      if (c.status !== 'ACTIVE' || !c.hasSchedule) continue;
      overdueCompared++;
      const pays = paysByUid.get(c.uid) ?? [];
      const paid = sum(pays.map((p) => p.contractAmount));
      // FIFO по графику без базы: взнос, затем строки по порядку
      let left = Math.max(0, paid - c.firstPaymentAmount);
      const schedule = c.schedule.map((s) => {
        const covered = Math.min(left, s.amount);
        left -= covered;
        return {
          dueDate: s.dueDate,
          amount: dec(s.amount),
          paidAmount: dec(covered),
        };
      });
      const f = contractFinance(
        {
          status: c.status,
          currency: c.currency,
          exchangeRate: c.exchangeRate === null ? null : dec(c.exchangeRate),
          totalAmount: dec(c.totalAmount),
          firstPaymentAmount: dec(c.firstPaymentAmount),
          contractDate: c.contractDate,
          payments: pays.map((p) => ({
            amountUzs: BigInt(p.amountUzs),
            contractAmount: dec(p.contractAmount),
          })),
          schedule,
        },
        asOf,
      );
      const oson = f.overdueAmount.toNumber();
      const uysot = debtByUid.get(c.uid)?.total ?? 0;
      if (!close(uysot, oson, c.currency === 'UZS' ? 1 : 0.05)) {
        overdueMismatches.push({
          number: c.number,
          uid: c.uid,
          uysot,
          oson,
          currency: c.currency,
        });
      }
    }
    checks.push(
      check(
        'Договоров с расхождением просрочки',
        0,
        overdueMismatches.length,
        0,
      ),
    );
  }

  return { checks, paidMismatches, overdueMismatches, overdueCompared };
}

/** После записи: те же итоги, но из базы. */
export async function reconcileDb(
  prisma: PrismaClient,
  plan: Plan,
  projectIds: number[],
): Promise<Check[]> {
  const imported = { startsWith: UYSOT_REF_PREFIX };
  const checks: Check[] = [];
  const [contracts, customers, payments, bookings] = await Promise.all([
    prisma.contract.findMany({
      where: { projectId: { in: projectIds }, externalRef: imported },
      select: {
        status: true,
        currency: true,
        totalAmount: true,
        firstPaymentAmount: true,
      },
    }),
    prisma.customer.count({
      where: { projectId: { in: projectIds }, externalRef: imported },
    }),
    prisma.customerPayment.findMany({
      where: {
        externalRef: imported,
        customer: { projectId: { in: projectIds } },
      },
      select: {
        currency: true,
        amount: true,
        amountUzs: true,
        type: true,
        method: true,
      },
    }),
    prisma.booking.count({
      where: { projectId: { in: projectIds }, externalRef: imported },
    }),
  ]);
  checks.push(
    check('База: договоров', plan.contracts.length, contracts.length, 0),
  );
  checks.push(check('База: клиентов', plan.customers.length, customers, 0));
  checks.push(
    check('База: платежей', plan.payments.length, payments.length, 0),
  );
  checks.push(check('База: броней', plan.bookings.length, bookings, 0));
  for (const cur of ['UZS', 'USD'] as Currency[]) {
    const p = plan.contracts.filter((c) => c.currency === cur);
    const b = contracts.filter((c) => c.currency === cur);
    if (!p.length && !b.length) continue;
    checks.push(
      check(
        `База: сумма договоров ${cur}`,
        sum(p.map((c) => c.totalAmount)),
        sum(b.map((c) => c.totalAmount.toNumber())),
        cur === 'UZS' ? 1 : 0.01,
      ),
    );
  }
  const dbIncome = incomeUzs(
    payments.map((p) => ({
      currency: p.currency,
      amount: p.amount.toNumber(),
      amountUzs: Number(p.amountUzs),
      type: p.type,
      method: p.method,
    })),
  );
  checks.push(
    check('База: общий доход, сум', incomeUzs(plan.payments), dbIncome),
  );
  return checks;
}

export function fmtNum(v: number | string): string {
  if (typeof v === 'string') return v;
  return v.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}
