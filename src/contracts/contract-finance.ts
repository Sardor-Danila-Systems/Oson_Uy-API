import { ContractStatus, Currency, Prisma } from '@prisma/client';
import { dec, toUzs } from '../common/money';

type Decimal = Prisma.Decimal;

export interface FinanceInput {
  status: ContractStatus;
  currency: Currency;
  exchangeRate: Decimal | null;
  totalAmount: Decimal;
  firstPaymentAmount: Decimal;
  contractDate: Date;
  payments: { amountUzs: bigint; contractAmount: Decimal }[];
  schedule: { dueDate: Date; amount: Decimal; paidAmount: Decimal }[];
}

export interface ContractFinance {
  /** В валюте договора */
  paidAmount: Decimal;
  remainingAmount: Decimal;
  overdueAmount: Decimal;
  /** Самая ранняя неоплаченная просроченная дата */
  overdueSince: Date | null;
  overdueDays: number;
  /** В сумах: оплачено — фактически полученные суммы, остальное — по курсу договора */
  paidUzs: bigint;
  remainingUzs: bigint;
  overdueUzs: bigint;
}

const ZERO = dec(0);
const DAY = 86_400_000;

/** Договоры, по которым ещё ждём оплату (у завершённых и отменённых долга нет). */
export const OPEN_STATUSES: ContractStatus[] = ['ACTIVE', 'BOOKED'];

/**
 * Единый расчёт оплаты, остатка и просрочки по договору. Используется
 * в списке договоров, карточке, клиентах, должниках, отчётах и документах,
 * чтобы цифры везде совпадали.
 *
 * Просрочка = недоплата по первоначальному взносу (если дата договора прошла)
 * + непокрытые части строк графика со сроком раньше `now`. Покрытие строк
 * берётся из распределения FIFO (paid_amount).
 */
export function contractFinance(
  c: FinanceInput,
  now: Date = new Date(),
): ContractFinance {
  const paidAmount = c.payments.reduce((s, p) => s.add(p.contractAmount), ZERO);
  const paidUzs = c.payments.reduce((s, p) => s + p.amountUzs, 0n);
  const remaining = c.totalAmount.sub(paidAmount);
  const remainingAmount = remaining.gt(0) ? remaining : ZERO;

  const items = overdueItems(c, now, paidAmount);
  const overdueAmount = items.reduce((s, i) => s.add(i.left), ZERO);
  const overdueSince = items.length ? items[0].dueDate : null;
  const overdueDays = items.length ? items[0].days : 0;

  const uzs = (v: Decimal) =>
    c.currency === 'USD' && !c.exchangeRate
      ? 0n
      : toUzs(v, c.currency, c.exchangeRate);

  return {
    paidAmount,
    remainingAmount,
    overdueAmount,
    overdueSince,
    overdueDays,
    paidUzs,
    remainingUzs: uzs(remainingAmount),
    overdueUzs: uzs(overdueAmount),
  };
}

export interface OverdueItem {
  /** id строки графика; null — недоплата первоначального взноса. */
  id: number | null;
  dueDate: Date;
  amount: Decimal;
  paidAmount: Decimal;
  /** Сколько не доплачено по строке, в валюте договора. */
  left: Decimal;
  days: number;
}

/**
 * Просроченные части: недоплата взноса (если дата договора прошла) и
 * непокрытые строки графика со сроком раньше `now`. Отсортированы от самой
 * старой. Для завершённых и отменённых договоров — пусто.
 */
export function overdueItems(
  c: Pick<
    FinanceInput,
    'status' | 'firstPaymentAmount' | 'contractDate' | 'payments'
  > & {
    schedule: (FinanceInput['schedule'][number] & { id?: number })[];
  },
  now: Date = new Date(),
  paidAmount?: Decimal,
): OverdueItem[] {
  if (!OPEN_STATUSES.includes(c.status)) return [];
  const days = (d: Date) =>
    Math.max(0, Math.floor((now.getTime() - d.getTime()) / DAY));
  const paid =
    paidAmount ?? c.payments.reduce((s, p) => s.add(p.contractAmount), ZERO);
  const paidNonNeg = paid.gt(0) ? paid : ZERO;
  const out: OverdueItem[] = [];

  const depositPaid = paidNonNeg.lt(c.firstPaymentAmount)
    ? paidNonNeg
    : c.firstPaymentAmount;
  const depositShort = c.firstPaymentAmount.sub(depositPaid);
  if (depositShort.gt(0) && c.contractDate < now) {
    out.push({
      id: null,
      dueDate: c.contractDate,
      amount: c.firstPaymentAmount,
      paidAmount: depositPaid,
      left: depositShort,
      days: days(c.contractDate),
    });
  }
  for (const item of c.schedule) {
    if (item.dueDate >= now) continue;
    const left = item.amount.sub(item.paidAmount);
    if (left.lte(0)) continue;
    out.push({
      id: item.id ?? null,
      dueDate: item.dueDate,
      amount: item.amount,
      paidAmount: item.paidAmount,
      left,
      days: days(item.dueDate),
    });
  }
  return out.sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
}

/** Поля договора и связей, нужные для contractFinance (для select/include). */
export const FINANCE_SELECT = {
  status: true,
  currency: true,
  exchangeRate: true,
  totalAmount: true,
  firstPaymentAmount: true,
  contractDate: true,
  payments: { select: { amountUzs: true, contractAmount: true } },
  paymentSchedule: {
    select: { dueDate: true, amount: true, paidAmount: true },
  },
} satisfies Prisma.ContractSelect;

/** Адаптер для результата запроса с FINANCE_SELECT. */
export function financeOf(
  c: Omit<FinanceInput, 'schedule'> & {
    paymentSchedule: FinanceInput['schedule'];
  },
  now?: Date,
): ContractFinance {
  return contractFinance({ ...c, schedule: c.paymentSchedule }, now);
}
