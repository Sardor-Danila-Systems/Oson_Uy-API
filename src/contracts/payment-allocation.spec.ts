import { dec } from '../common/money';
import { allocatePayments } from './payment-allocation';
import { contractFinance, overdueItems } from './contract-finance';

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const items = (amounts: number[], start = '2027-01-20') =>
  amounts.map((a, i) => {
    const due = d(start);
    due.setUTCMonth(due.getUTCMonth() + i);
    return { id: i + 1, amount: dec(a), sortOrder: i, dueDate: due };
  });
const pay = (id: number, amount: number, date: string) => ({
  id,
  contractAmount: dec(amount),
  paidAt: d(date),
});

describe('allocatePayments (FIFO)', () => {
  it('сначала взнос, потом строки по порядку; частичная оплата', () => {
    const r = allocatePayments(dec(100), items([50, 50, 50]), [
      pay(1, 100, '2026-12-20'),
      pay(2, 70, '2027-01-18'),
    ]);
    expect(r.depositPaid.toNumber()).toBe(100);
    expect(r.items.map((i) => i.paidAmount.toNumber())).toEqual([50, 20, 0]);
    expect(r.items.map((i) => i.isPaid)).toEqual([true, false, false]);
    expect(r.items[0].paymentId).toBe(2);
    expect(r.items[0].paidAt).toEqual(d('2027-01-18'));
    expect(r.items[1].paymentId).toBe(2);
    expect(r.items[1].paidAt).toBeNull();
  });

  it('один крупный платёж закрывает несколько месяцев (раньше закрывал один)', () => {
    const r = allocatePayments(dec(0), items([100, 100, 100]), [
      pay(1, 250, '2027-01-10'),
    ]);
    expect(r.items.map((i) => i.isPaid)).toEqual([true, true, false]);
    expect(r.items[2].paidAmount.toNumber()).toBe(50);
  });

  it('несколько мелких платежей закрывают одну строку; дата — последнего', () => {
    const r = allocatePayments(dec(0), items([100, 100]), [
      pay(2, 40, '2027-01-15'),
      pay(1, 60, '2027-01-05'),
    ]);
    // сортировка по дате: 60 (05.01), затем 40 (15.01)
    expect(r.items[0].isPaid).toBe(true);
    expect(r.items[0].paymentId).toBe(2);
    expect(r.items[0].paidAt).toEqual(d('2027-01-15'));
  });

  it('если взнос не внесён, платёж сначала идёт во взнос', () => {
    const r = allocatePayments(dec(100), items([50]), [
      pay(1, 120, '2027-01-01'),
    ]);
    expect(r.depositPaid.toNumber()).toBe(100);
    expect(r.items[0].paidAmount.toNumber()).toBe(20);
  });

  it('возврат уменьшает покрытие с конца', () => {
    const r = allocatePayments(dec(0), items([100, 100]), [
      pay(1, 200, '2027-01-01'),
      pay(2, -50, '2027-02-01'),
    ]);
    expect(r.items.map((i) => i.paidAmount.toNumber())).toEqual([100, 50]);
    expect(r.items[1].isPaid).toBe(false);
  });

  it('доллары с центами', () => {
    const r = allocatePayments(dec('6283.92'), items([4403.27, 4403.27]), [
      pay(1, 6283.92, '2026-12-20'),
      pay(2, 4403.27, '2027-01-20'),
      pay(3, 0.5, '2027-01-21'),
    ]);
    expect(r.items[0].isPaid).toBe(true);
    expect(r.items[1].paidAmount.toString()).toBe('0.5');
  });
});

describe('contractFinance', () => {
  const base = {
    status: 'ACTIVE' as const,
    currency: 'UZS' as const,
    exchangeRate: null,
    totalAmount: dec(400),
    firstPaymentAmount: dec(100),
    contractDate: d('2026-12-01'),
  };

  it('просрочка — непокрытые части прошедших строк', () => {
    const f = contractFinance(
      {
        ...base,
        payments: [
          { amountUzs: 100n, contractAmount: dec(100) },
          { amountUzs: 120n, contractAmount: dec(120) },
        ],
        schedule: [
          { dueDate: d('2027-01-01'), amount: dec(100), paidAmount: dec(100) },
          { dueDate: d('2027-02-01'), amount: dec(100), paidAmount: dec(20) },
          { dueDate: d('2027-03-01'), amount: dec(100), paidAmount: dec(0) },
        ],
      },
      d('2027-02-15'),
    );
    expect(f.paidAmount.toNumber()).toBe(220);
    expect(f.remainingAmount.toNumber()).toBe(180);
    expect(f.overdueAmount.toNumber()).toBe(80);
    expect(f.overdueSince).toEqual(d('2027-02-01'));
    expect(f.overdueDays).toBe(14);
    expect(f.overdueUzs).toBe(80n);
  });

  it('недоплаченный взнос тоже просрочка', () => {
    const f = contractFinance(
      { ...base, payments: [], schedule: [] },
      d('2026-12-05'),
    );
    expect(f.overdueAmount.toNumber()).toBe(100);
    expect(f.overdueDays).toBe(4);
  });

  it('у завершённого договора просрочки нет; USD в сумах по курсу', () => {
    const f = contractFinance(
      {
        ...base,
        status: 'COMPLETED',
        currency: 'USD',
        exchangeRate: dec(12900),
        payments: [{ amountUzs: 1_290_000n, contractAmount: dec(100) }],
        schedule: [
          { dueDate: d('2027-01-01'), amount: dec(300), paidAmount: dec(0) },
        ],
      },
      d('2027-02-01'),
    );
    expect(f.overdueAmount.toNumber()).toBe(0);
    expect(f.remainingUzs).toBe(3_870_000n);
  });
});

describe('overdueItems', () => {
  it('недоплата взноса и непокрытые строки, от самой старой', () => {
    const items = overdueItems(
      {
        status: 'ACTIVE',
        firstPaymentAmount: dec(100),
        contractDate: d('2026-12-01'),
        payments: [{ amountUzs: 60n, contractAmount: dec(60) }],
        schedule: [
          {
            id: 7,
            dueDate: d('2027-01-01'),
            amount: dec(100),
            paidAmount: dec(0),
          },
          {
            id: 8,
            dueDate: d('2027-02-01'),
            amount: dec(100),
            paidAmount: dec(0),
          },
        ],
      },
      d('2027-01-11'),
    );
    expect(items.map((i) => [i.id, i.left.toNumber(), i.days])).toEqual([
      [null, 40, 41],
      [7, 100, 10],
    ]);
  });

  it('у отменённого договора пусто', () => {
    expect(
      overdueItems(
        {
          status: 'CANCELED',
          firstPaymentAmount: dec(100),
          contractDate: d('2026-12-01'),
          payments: [],
          schedule: [],
        },
        d('2027-01-11'),
      ),
    ).toEqual([]);
  });
});
