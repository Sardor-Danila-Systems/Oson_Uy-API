import {
  detectKind,
  num,
  parseDate,
  parseDateTime,
  parsePhones,
  SIGNATURES,
  splitComplex,
  splitPassport,
  UApartment,
  UBooking,
  UClient,
  UContract,
  UContractTotals,
  UPayment,
} from './parse';
import {
  assignContractNumbers,
  buildPlan,
  paymentCurrency,
  PlanInput,
} from './plan';
import { matchApiSchedules, parseScheduleFile, parseSchedules } from './load';
import { toSheet } from './xlsx';

describe('uysot parse helpers', () => {
  it('reads numbers with spaces, commas and currency', () => {
    expect(num('590040000.00 UZS')).toBe(590040000);
    expect(num('1 234,5')).toBe(1234.5);
    expect(num(null)).toBe(0);
    expect(num(42)).toBe(42);
  });

  it('treats Uysot times as Tashkent time', () => {
    expect(parseDateTime('20.12.2026 17:58')?.toISOString()).toBe(
      '2026-12-20T12:58:00.000Z',
    );
    expect(parseDateTime('20.12.2026')?.toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
    expect(parseDate('2027-01-16')?.toISOString()).toBe(
      '2027-01-16T00:00:00.000Z',
    );
    expect(parseDateTime('')).toBeNull();
  });

  it('splits phones, complexes and passports', () => {
    expect(parsePhones('+998901234567, +998931234567')).toEqual([
      '998901234567',
      '998931234567',
    ]);
    expect(splitComplex('Avenue Plaza(4-Blok)')).toEqual({
      complex: 'Avenue Plaza',
      block: '4-Blok',
    });
    expect(splitComplex('Avenue Plaza (8-Blok)')).toEqual({
      complex: 'Avenue Plaza',
      block: '8-Blok',
    });
    expect(splitPassport('AD 8167099')).toEqual({
      series: 'AD',
      number: '8167099',
    });
    expect(splitPassport('123456789')).toEqual({
      series: null,
      number: '123456789',
    });
  });

  it('recognises exports by their columns', () => {
    expect(detectKind(SIGNATURES.contracts)).toBe('contracts');
    expect(detectKind([...SIGNATURES.contractTotals, 'Лишняя колонка'])).toBe(
      'contractTotals',
    );
    expect(detectKind(['Клиент', 'Что-то'])).toBeNull();
  });

  it('stops the table at the first empty row and keeps the totals below', () => {
    const sheet = toSheet([
      ['A', 'B'],
      [1, 'x'],
      [2, 'y'],
      [null, ''],
      ['UZS', 3],
    ]);
    expect(sheet.rows).toEqual([
      { A: 1, B: 'x' },
      { A: 2, B: 'y' },
    ]);
    expect(sheet.tail).toEqual([['UZS', 3]]);
  });

  it('reads the schedules file', () => {
    const m = parseSchedules(
      JSON.stringify({
        contracts: {
          '261930292': [
            ['2026-12-16', 100, 'initial'],
            ['2027-01-16', 50],
          ],
        },
      }),
    );
    expect(m.get('261930292')).toEqual([
      {
        dueDate: new Date('2026-12-16T00:00:00Z'),
        amount: 100,
        kind: 'initial',
      },
      {
        dueDate: new Date('2027-01-16T00:00:00Z'),
        amount: 50,
        kind: 'monthly',
      },
    ]);
  });
});

describe('paymentCurrency', () => {
  it('detects the currency from the exchange columns', () => {
    // 10 000 USD → 121 186 700 сум
    expect(
      paymentCurrency(
        { amount: 10000, exchanged: 121186700, rate: 12118.67 },
        'UZS',
      ),
    ).toBe('USD');
    // 60 500 000 сум → 4 992,3 USD
    expect(
      paymentCurrency(
        { amount: 60500000, exchanged: 4992.3, rate: 12118.67 },
        'USD',
      ),
    ).toBe('UZS');
    // курс 1 — пересчёта не было
    expect(
      paymentCurrency(
        { amount: 275040000, exchanged: 275040000, rate: 1 },
        'UZS',
      ),
    ).toBe('UZS');
    expect(paymentCurrency({ amount: 5, exchanged: 0, rate: 0 }, 'USD')).toBe(
      'USD',
    );
  });
});

describe('assignContractNumbers', () => {
  const at = (d: string) => new Date(d);
  it('keeps unique numbers and disambiguates repeats', () => {
    const numbers = assignContractNumbers([
      {
        uid: '1',
        projectId: 1,
        uysotNumber: 'AVE-7',
        block: '1-Blok',
        status: 'ACTIVE',
        contractDate: at('2025-01-01'),
      },
      {
        uid: '2',
        projectId: 1,
        uysotNumber: 'AVE-13',
        block: '1-Blok',
        status: 'ACTIVE',
        contractDate: at('2025-01-01'),
      },
      {
        uid: '3',
        projectId: 1,
        uysotNumber: 'AVE-13',
        block: '4-Blok',
        status: 'ACTIVE',
        contractDate: at('2025-02-01'),
      },
      {
        uid: '4',
        projectId: 1,
        uysotNumber: 'AVE-13',
        block: '4-Blok',
        status: 'CANCELED',
        contractDate: at('2025-01-15'),
      },
      {
        uid: '5',
        projectId: 1,
        uysotNumber: 'AVE-20',
        block: '2-Blok',
        status: 'CANCELED',
        contractDate: at('2025-01-15'),
      },
      {
        uid: '6',
        projectId: 1,
        uysotNumber: 'AVE-20',
        block: '2-Blok',
        status: 'CANCELED',
        contractDate: at('2025-03-15'),
      },
      {
        uid: '7',
        projectId: 2,
        uysotNumber: 'AVE-7',
        block: 'A',
        status: 'ACTIVE',
        contractDate: at('2025-01-01'),
      },
    ]);
    expect(Object.fromEntries(numbers)).toEqual({
      '1': 'AVE-7',
      '2': 'AVE-13 (1-Blok)',
      '3': 'AVE-13 (4-Blok)',
      '4': 'AVE-13 (4-Blok) отм.',
      '5': 'AVE-20 отм.',
      '6': 'AVE-20 отм. 2',
      '7': 'AVE-7',
    });
  });
});

describe('buildPlan', () => {
  const apt = (
    number: string,
    state: UApartment['state'],
    stateLabel: string,
  ): UApartment => ({
    complex: 'Avenue Plaza',
    block: '1-Blok',
    number,
    floor: 2,
    rooms: 2,
    area: 50,
    pricePerM2: 10_000_000,
    pricePerM2Renovated: 12_000_000,
    price: 500_000_000,
    priceRenovated: 600_000_000,
    renovated: false,
    state,
    stateLabel,
    terraceArea: null,
  });
  const client: UClient = {
    name: 'ALIYEV  VALI',
    phones: ['998901112233'],
    region: 'Самаркандская область',
    manager: 'Testov Menejer',
    registeredAt: new Date('2025-01-01T07:00:00Z'),
    status: 'Активный',
    balance: { amount: 0, currency: 'UZS' },
    birthDate: new Date('1990-05-05T00:00:00Z'),
    clientType: 'Стандарт',
  };
  const contract = (
    uid: string,
    aptNo: string,
    status: UContract['status'],
    date: string,
  ): UContract => ({
    uid,
    number: `AVE-${aptNo}`,
    clientName: 'Aliyev Vali',
    phones: ['998901112233'],
    passport: 'AD1234567',
    pinfl: '30101957080013',
    address: 'Самарканд',
    inn: null,
    date: new Date(date),
    complex: 'Avenue Plaza',
    block: '1-Blok',
    apartmentNumber: aptNo,
    area: 50,
    floor: 2,
    rooms: 2,
    manager: 'Testov Menejer',
    status,
    priceBeforeDiscount: 500_000_000,
    agreedAmount: 500_000_000,
    discountPercent: 0,
    discountAmount: 0,
    initialPayment: 100_000_000,
    renovated: false,
    cancelReason: status === 'Отменено' ? 'Перенос' : null,
    description: null,
  });
  const totals = (uid: string): UContractTotals => ({
    uid,
    number: '',
    currency: 'UZS',
    status: '',
    agreedAmount: 500_000_000,
    paidAmount: 0,
    remainingAmount: 0,
    overdueMonthly: 0,
    initialPaid: 0,
    initialPayment: 100_000_000,
    balancePaid: 0,
  });
  const pay = (over: Partial<UPayment>): UPayment => ({
    no: '1',
    contractNumber: '',
    contractUid: null,
    clientName: 'ALIYEV VALI',
    paidAt: new Date('2025-01-02T07:00:00Z'),
    manager: '',
    complex: 'Avenue Plaza',
    method: 'Наличными',
    purpose: 'Договор',
    prepayment: 0,
    monthly: 0,
    amount: 0,
    exchanged: 0,
    rate: 0,
    transaction: 'Доход',
    comment: null,
    status: 'Активный',
    ...over,
  });
  const booking: UBooking = {
    clientName: 'Aliyev Vali',
    phones: ['998901112233'],
    createdAt: new Date('2025-01-20T07:00:00Z'),
    complex: 'Avenue Plaza',
    block: '1-Blok',
    apartmentNumber: '2',
    period: 3,
    agreedAmount: 500_000_000,
    prepayment: 0,
    manager: 'Testov Menejer',
    status: 'Контракт заключен',
  };

  const input = (): PlanInput => ({
    apartments: [
      apt('1', 'AVAILABLE', 'В продаже'),
      apt('2', 'SOLD', 'Распроданный'),
      apt('3', 'BOOKED', 'Занятый'),
    ],
    clients: [client],
    contracts: [
      contract('100', '1', 'Отменено', '2025-01-02T06:00:00Z'),
      contract('101', '2', 'Активный', '2025-02-01T06:00:00Z'),
    ],
    contractTotals: [totals('100'), totals('101')],
    payments: [
      pay({
        no: '1',
        contractUid: '100',
        contractNumber: 'AVE-1',
        amount: 100_000_000,
        prepayment: 100_000_000,
      }),
      pay({
        no: '2',
        purpose: 'Клиент',
        method: 'Баланс клиента',
        amount: 100_000_000,
        exchanged: 100_000_000,
        rate: 1,
        paidAt: new Date('2025-01-25T07:00:00Z'),
        complex: '',
      }),
      pay({
        no: '3',
        contractUid: '101',
        contractNumber: 'AVE-2',
        amount: 150_000_000,
        prepayment: 100_000_000,
        monthly: 50_000_000,
        paidAt: new Date('2025-02-01T08:00:00Z'),
      }),
    ],
    bookings: [booking],
    schedules: new Map([
      [
        '101',
        [
          {
            dueDate: new Date('2025-02-01T00:00:00Z'),
            amount: 100_000_000,
            kind: 'initial' as const,
          },
          ...[3, 4, 5, 6, 7, 8, 9, 10].map((m) => ({
            dueDate: new Date(Date.UTC(2025, m - 1, 1)),
            amount: 50_000_000,
            kind: 'monthly' as const,
          })),
        ],
      ],
    ]),
    projects: new Map([['Avenue Plaza', 7]]),
    leadsProjectId: 7,
    usdRate: 12_000,
    now: new Date('2026-12-21T00:00:00Z'),
    bookingDays: 14,
    managers: new Map([['TESTOV MENEJER', 55]]),
  });

  it('builds customers, contracts, payments and statuses', () => {
    const plan = buildPlan(input());
    expect(plan.customers).toHaveLength(1);
    const [customer] = plan.customers;
    expect(customer).toMatchObject({
      projectId: 7,
      name: 'ALIYEV VALI',
      phone: '998901112233',
      passportSeries: 'AD',
      passportNumber: '1234567',
      apartmentKey: 'Avenue Plaza|1-Blok|2',
    });

    const active = plan.contracts.find((c) => c.uid === '101');
    expect(active).toMatchObject({
      status: 'ACTIVE',
      managerId: 55,
      firstPaymentAmount: 100_000_000,
      monthlyAmount: 50_000_000,
      termMonths: 8,
      paymentDay: 1,
      paymentMethod: 'INSTALLMENT',
      customerRef: customer.ref,
    });
    expect(active.schedule).toHaveLength(8);

    // Зачисление на баланс связано с расторгнутым договором как возврат
    const refund = plan.payments.find((p) => p.uysot.no === '2');
    expect(refund).toMatchObject({
      contractUid: '100',
      amount: -100_000_000,
      method: 'BALANCE',
      type: 'OTHER',
    });
    expect(plan.balances).toEqual([
      {
        clientName: 'ALIYEV VALI',
        uysot: 0,
        planned: 100_000_000,
        currency: 'UZS',
      },
    ]);

    const deposit = plan.payments.find((p) => p.uysot.no === '3');
    expect(deposit).toMatchObject({
      type: 'DEPOSIT',
      method: 'CASH',
      contractAmount: 150_000_000,
      amountUzs: 150_000_000,
    });

    const status = Object.fromEntries(
      plan.apartments.map((a) => [a.number, a.status]),
    );
    expect(status).toEqual({
      '1': 'AVAILABLE',
      '2': 'INSTALLMENT',
      '3': 'RESERVED',
    });

    expect(plan.bookings[0]).toMatchObject({
      status: 'CONVERTED',
      contractUid: '101',
      managerId: 55,
    });
    expect(plan.skipped).toEqual([]);
  });

  it('refuses a complex that is not mapped to a project', () => {
    const i = input();
    i.projects = new Map();
    expect(() => buildPlan(i)).toThrow(/не сопоставлен/);
  });

  it('warns about installment contracts without a schedule', () => {
    const i = input();
    i.schedules = null;
    const plan = buildPlan(i);
    expect(plan.contracts.find((c) => c.uid === '101').hasSchedule).toBe(false);
    expect(plan.warnings.join('\n')).toMatch(/Нет графика платежей у 1/);
  });
});

describe('uysot schedules from the browser script', () => {
  const c = (
    uid: string,
    date: string,
    status: UContract['status'],
    agreedAmount = 600_000_000,
  ): UContract =>
    ({
      uid,
      number: 'AVE-13',
      date: parseDateTime(date),
      complex: 'Avenue Plaza',
      block: '4-Blok',
      apartmentNumber: '13',
      status,
      agreedAmount,
    }) as UContract;
  const item = (over: Record<string, unknown> = {}) => ({
    id: 247071,
    number: 'AVE-13',
    created: '16.12.2026 15:55',
    complex: 'Avenue Plaza',
    block: '4-Blok',
    flat: '13',
    amount: 600_000_000,
    status: 'ACTIVE',
    rows: [
      ['2026-12-16', 100_000_000, 'initial'],
      ['2027-01-15', 500_000_000, 'monthly'],
    ],
    ...over,
  });

  it('reads the browser file format', () => {
    const f = parseScheduleFile(
      JSON.stringify({
        source: 'uysot-api',
        items: [item()],
        failed: ['MP-1'],
      }),
    );
    expect(f.byUid.size).toBe(0);
    expect(f.api).toHaveLength(1);
    expect(f.failed).toEqual(['MP-1']);
  });

  it('matches schedules to contracts by date, complex, block and flat', () => {
    const contracts = [
      c('261930292', '16.12.2026 15:55', 'Активный'),
      // тот же номер квартиры раньше, отменён
      c('251930203', '05.08.2025 14:54', 'Отменено'),
    ];
    const { schedules, issues } = matchApiSchedules(
      [
        item(),
        item({ id: 1, created: '01.01.2026 10:00', number: 'AVE-99' }),
      ] as never,
      contracts,
    );
    expect([...schedules.keys()]).toEqual(['261930292']);
    expect(schedules.get('261930292')?.[0]).toEqual({
      dueDate: new Date('2026-12-16T00:00:00Z'),
      amount: 100_000_000,
      kind: 'initial',
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('AVE-99');
  });

  it('prefers the open contract, then the same amount, when several match', () => {
    const contracts = [
      c('1', '16.12.2026 15:55', 'Отменено'),
      c('2', '16.12.2026 15:55', 'Активный', 700_000_000),
      c('3', '16.12.2026 15:55', 'Активный'),
    ];
    const { schedules, issues } = matchApiSchedules(
      [item()] as never,
      contracts,
    );
    expect([...schedules.keys()]).toEqual(['3']);
    expect(issues).toEqual([]);
  });
});
