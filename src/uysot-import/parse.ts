import { Cell, Row, Sheet } from './xlsx';

/**
 * Разбор выгрузок Uysot (app.uysot.uz → Excel). Каждая выгрузка узнаётся по
 * заголовкам, а не по имени файла: имена у Uysot общие («document-…»).
 */

export type UCurrency = 'UZS' | 'USD';

export type ExportKind =
  | 'apartments'
  | 'clients'
  | 'contracts'
  | 'contractTotals'
  | 'payments'
  | 'bookings'
  | 'debts'
  | 'debtsWithPayments';

/** Обязательные колонки каждой выгрузки: по ним узнаём файл и проверяем формат. */
export const SIGNATURES: Record<ExportKind, string[]> = {
  apartments: [
    'Название места жительства',
    'Блок',
    'Номер квартиры',
    'Этаж',
    'Количество комнат',
    'Площадь',
    '1 мкв без ремонта',
    '1 мкв с ремонтом',
    'Итого цена без ремонта',
    'Итоговая цена с ремонтом',
    'Состояние ремонта',
    'Состояние',
  ],
  clients: [
    'Клиент',
    'Номер телефона',
    'Место жительства',
    'Ответственный',
    'Дата регистрации',
    'Статус',
    'День рождения',
  ],
  contracts: [
    'Контракт номер',
    'Номер платежа по договору',
    'Клиент',
    'Номер телефона',
    'Паспортные данные клиента',
    'ПИНФЛ',
    'Адрес клиента',
    'Дата',
    'Название комплекса',
    'Номер дома',
    'Площадь',
    'Этаж',
    'Количество комнат',
    'Ответственный',
    'Статус',
    'Сумма контракта до скидки',
    'Согласованная сумма',
    'Скидка от начальной цены (%)',
    'Скидка от начальной цены',
    'Первоначальный платеж',
  ],
  contractTotals: [
    'Контракт номер',
    'Номер платежа по договору',
    'Валюта контракта',
    'Контракт статус',
    'Сумма остатка контракта',
    'Выплаченная сумма',
    'Оставшееся Сумма',
    'Ежемесячные долги',
  ],
  payments: [
    'Номер платежа',
    'Контракт номер',
    'Номер платежа по контракту',
    'Клиент',
    'Дата',
    'Название ЖК',
    'Способ оплаты',
    'Назначение платежа',
    'Предоплата',
    'Ежемесячный платеж',
    'Количество',
    'Сумма обмена',
    'Обменный курс',
    'Трансакция',
    'Статус оплаты',
  ],
  bookings: [
    'Клиент',
    'Номер клиента',
    'Дата',
    'Название комплекса',
    'Номер дома',
    'Оставшийся период',
    'Согласованная сумма',
    'Ответственный сотрудник',
    'Статус',
  ],
  debts: [
    'Контракт номер',
    'Номер платежа по контракту',
    'Жилой комплекс',
    'Номер квартиры',
    'Задолженность по первоначальному платежу',
    'Задолженность по ежемесячным платежам',
    'Сумма долга',
  ],
  debtsWithPayments: [
    'Номер контракта',
    'Номер платежа',
    'Дата, которую нужно оплатить',
    'Общая задолженность',
    'Сумма просроченной задолженности',
  ],
};

/** Какая это выгрузка; null — не узнали. Подходит самая специфичная подпись. */
export function detectKind(header: string[]): ExportKind | null {
  const set = new Set(header);
  let best: ExportKind | null = null;
  let bestSize = 0;
  for (const [kind, cols] of Object.entries(SIGNATURES) as [
    ExportKind,
    string[],
  ][]) {
    if (cols.every((c) => set.has(c)) && cols.length > bestSize) {
      best = kind;
      bestSize = cols.length;
    }
  }
  return best;
}

// ─── Значения ячеек ───────────────────────────────────────────────────────────

export function str(v: Cell | undefined): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).replace(/\s+/g, ' ').trim();
}

/** Число из ячейки: 1234.5, "1 234,5", "590040000.00 UZS". Пусто → 0. */
export function num(v: Cell | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const s = str(v)
    .replace(/[^\d,.-]/g, '')
    .replace(',', '.');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : 0;
}

/** Деньги с валютой: "590040000.00 UZS" → { amount, currency }. */
export function money(
  v: Cell | undefined,
): { amount: number; currency: UCurrency | null } | null {
  const s = str(v);
  if (!s) return null;
  const currency = /USD/i.test(s) ? 'USD' : /UZS|сум/i.test(s) ? 'UZS' : null;
  return { amount: num(v), currency };
}

/** Uysot работает по Ташкенту (UTC+5, без перехода на летнее время). */
const TZ_OFFSET_H = 5;

/** "20.12.2026 17:58" (время Ташкента) → момент времени. Пусто/мусор → null. */
export function parseDateTime(v: Cell | undefined): Date | null {
  if (v instanceof Date) return v;
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(
    str(v),
  );
  if (!m) return null;
  const [, d, mo, y, hh, mm] = m;
  if (hh === undefined) return parseDate(v);
  return new Date(Date.UTC(+y, +mo - 1, +d, +hh - TZ_OFFSET_H, +mm));
}

/** "20.12.2026" → полночь UTC этой даты (так даты хранит и дашборд). */
export function parseDate(v: Cell | undefined): Date | null {
  if (v instanceof Date) {
    return new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()));
  }
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(str(v));
  if (!m) {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(v));
    if (!iso) return null;
    return new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
  }
  return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
}

/** Имя для сравнения: верхний регистр, один пробел, единый апостроф. */
export function normName(s: string): string {
  return s
    .replace(/[‘’ʻʼ`´']/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/** Имя для показа: без лишних пробелов. */
export function cleanName(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** "+998901234567, +998931234567" → ["998901234567", "998931234567"]. */
export function parsePhones(v: Cell | undefined): string[] {
  const out: string[] = [];
  for (const part of str(v).split(/[,;/]+/)) {
    const digits = part.replace(/\D/g, '');
    if (digits.length >= 5 && !out.includes(digits)) out.push(digits);
  }
  return out;
}

/** "Avenue Plaza(4-Blok)" / "Avenue Plaza (8-Blok)" → ЖК и блок. */
export function splitComplex(v: Cell | undefined): {
  complex: string;
  block: string;
} {
  const s = str(v);
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(s);
  if (!m) return { complex: s, block: '' };
  return { complex: m[1].trim(), block: m[2].trim() };
}

/** "Avenue Plaza, " → "Avenue Plaza" (выгрузка долгов добавляет запятые). */
const stripComma = (v: Cell | undefined) => str(v).replace(/,\s*$/, '').trim();

/** "AD8167099" / "AD 8167099" → серия и номер. */
export function splitPassport(v: Cell | undefined): {
  series: string | null;
  number: string | null;
} {
  const s = str(v).toUpperCase().replace(/\s+/g, '');
  if (!s) return { series: null, number: null };
  const m = /^([A-ZА-Я]{1,3})(\d+)$/.exec(s);
  if (m) return { series: m[1], number: m[2] };
  return { series: null, number: s };
}

// ─── Записи выгрузок ──────────────────────────────────────────────────────────

export type ApartmentState = 'AVAILABLE' | 'SOLD' | 'BOOKED' | 'OTHER';

export interface UApartment {
  complex: string;
  block: string;
  number: string;
  floor: number;
  rooms: number;
  area: number;
  pricePerM2: number;
  pricePerM2Renovated: number;
  price: number;
  priceRenovated: number;
  renovated: boolean;
  state: ApartmentState;
  stateLabel: string;
  terraceArea: number | null;
}

const APARTMENT_STATE: Record<string, ApartmentState> = {
  'В продаже': 'AVAILABLE',
  Распроданный: 'SOLD',
  Занятый: 'BOOKED',
};

export function parseApartments(sheet: Sheet): UApartment[] {
  return sheet.rows.map((r) => {
    const stateLabel = str(r['Состояние']);
    const terrace = num(r['Площадь террасы']);
    return {
      complex: str(r['Название места жительства']),
      block: str(r['Блок']),
      number: str(r['Номер квартиры']),
      floor: Math.round(num(r['Этаж'])),
      rooms: Math.round(num(r['Количество комнат'])),
      area: num(r['Площадь']),
      pricePerM2: num(r['1 мкв без ремонта']),
      pricePerM2Renovated: num(r['1 мкв с ремонтом']),
      price: num(r['Итого цена без ремонта']),
      priceRenovated: num(r['Итоговая цена с ремонтом']),
      renovated: /^Отремонтирован/i.test(str(r['Состояние ремонта'])),
      state: APARTMENT_STATE[stateLabel] ?? 'OTHER',
      stateLabel,
      terraceArea: terrace > 0 ? terrace : null,
    };
  });
}

export interface UClient {
  name: string;
  phones: string[];
  region: string | null;
  manager: string;
  registeredAt: Date | null;
  status: string;
  /** Баланс клиента из колонки «Количество» */
  balance: { amount: number; currency: UCurrency | null } | null;
  birthDate: Date | null;
  clientType: string;
}

export function parseClients(sheet: Sheet): UClient[] {
  return sheet.rows.map((r) => {
    const region = str(r['Место жительства']);
    return {
      name: cleanName(str(r['Клиент'])),
      phones: parsePhones(r['Номер телефона']),
      region: region && region !== '-' ? region : null,
      manager: str(r['Ответственный']),
      registeredAt: parseDateTime(r['Дата регистрации']),
      status: str(r['Статус']),
      balance: money(r['Количество']),
      birthDate: parseDate(r['День рождения']),
      clientType: str(r['Тип клиента']),
    };
  });
}

export type UContractStatus =
  | 'Начальный'
  | 'Активный'
  | 'Завершенный'
  | 'Отменено';

export interface UContract {
  /** «Номер платежа по договору» — единственный уникальный номер договора в Uysot */
  uid: string;
  /** «Контракт номер» (AVE-13): в Uysot не уникален */
  number: string;
  clientName: string;
  phones: string[];
  passport: string;
  pinfl: string | null;
  address: string | null;
  inn: string | null;
  date: Date;
  complex: string;
  block: string;
  apartmentNumber: string;
  area: number;
  floor: number;
  rooms: number;
  manager: string;
  status: UContractStatus;
  priceBeforeDiscount: number;
  agreedAmount: number;
  discountPercent: number;
  discountAmount: number;
  initialPayment: number;
  renovated: boolean;
  cancelReason: string | null;
  description: string | null;
}

export function parseContracts(sheet: Sheet): UContract[] {
  return sheet.rows.map((r) => {
    const { complex, block } = splitComplex(r['Название комплекса']);
    const date = parseDateTime(r['Дата']);
    if (!date) {
      throw new Error(
        `Договор ${str(r['Контракт номер'])}: не разобрана дата «${str(r['Дата'])}»`,
      );
    }
    return {
      uid: str(r['Номер платежа по договору']),
      number: str(r['Контракт номер']),
      clientName: cleanName(str(r['Клиент'])),
      phones: parsePhones(r['Номер телефона']),
      passport: str(r['Паспортные данные клиента']),
      pinfl: str(r['ПИНФЛ']) || null,
      address: str(r['Адрес клиента']) || null,
      inn: str(r['ИНН клиента']) || null,
      date,
      complex,
      block,
      apartmentNumber: str(r['Номер дома']),
      area: num(r['Площадь']),
      floor: Math.round(num(r['Этаж'])),
      rooms: Math.round(num(r['Количество комнат'])),
      manager: str(r['Ответственный']),
      status: str(r['Статус']) as UContractStatus,
      priceBeforeDiscount: num(r['Сумма контракта до скидки']),
      agreedAmount: num(r['Согласованная сумма']),
      discountPercent: num(r['Скидка от начальной цены (%)']),
      discountAmount: num(r['Скидка от начальной цены']),
      initialPayment: num(r['Первоначальный платеж']),
      renovated: /^Отремонтирован/i.test(str(r['Состояние ремонта'])),
      cancelReason: str(r['Пояснение при расторжении договора']) || null,
      description: str(r['Описание договора']) || null,
    };
  });
}

/** «Платежи договора»: валюта и итоги оплат по каждому договору. */
export interface UContractTotals {
  uid: string;
  number: string;
  currency: UCurrency;
  status: string;
  agreedAmount: number;
  paidAmount: number;
  remainingAmount: number;
  overdueMonthly: number;
  initialPaid: number;
  initialPayment: number;
  balancePaid: number;
}

export function parseContractTotals(sheet: Sheet): UContractTotals[] {
  return sheet.rows.map((r) => ({
    uid: str(r['Номер платежа по договору']),
    number: str(r['Контракт номер']),
    currency: str(r['Валюта контракта']) === 'USD' ? 'USD' : 'UZS',
    status: str(r['Контракт статус']),
    agreedAmount: num(r['Сумма остатка контракта']),
    paidAmount: num(r['Выплаченная сумма']),
    remainingAmount: num(r['Оставшееся Сумма']),
    overdueMonthly: num(r['Ежемесячные долги']),
    initialPaid: num(r['Оплата за первоначальный взнос']),
    initialPayment: num(r['Первоначальный платеж']),
    balancePaid: num(r['Балансовые платежи']),
  }));
}

export interface UPayment {
  /** «Номер платежа»: в ранних платежах Uysot повторяется */
  no: string;
  contractNumber: string;
  /** «Номер платежа по контракту» = uid договора; пусто для платежей без договора */
  contractUid: string | null;
  clientName: string;
  paidAt: Date;
  manager: string;
  complex: string;
  method: string;
  purpose: string;
  prepayment: number;
  monthly: number;
  /** «Количество»: сумма в валюте платежа */
  amount: number;
  /** «Сумма обмена»: та же сумма в другой валюте (USD ↔ UZS) */
  exchanged: number;
  rate: number;
  /** «Доход» или «Затрат» */
  transaction: string;
  comment: string | null;
  status: string;
}

export function parsePayments(sheet: Sheet): UPayment[] {
  return sheet.rows.map((r) => {
    const paidAt = parseDateTime(r['Дата']);
    if (!paidAt) {
      throw new Error(
        `Платёж №${str(r['Номер платежа'])}: не разобрана дата «${str(r['Дата'])}»`,
      );
    }
    return {
      no: str(r['Номер платежа']),
      contractNumber: str(r['Контракт номер']),
      contractUid: str(r['Номер платежа по контракту']) || null,
      clientName: cleanName(str(r['Клиент'])),
      paidAt,
      manager: str(r['Ответственный']),
      complex: str(r['Название ЖК']),
      method: str(r['Способ оплаты']),
      purpose: str(r['Назначение платежа']),
      prepayment: num(r['Предоплата']),
      monthly: num(r['Ежемесячный платеж']),
      amount: num(r['Количество']),
      exchanged: num(r['Сумма обмена']),
      rate: num(r['Обменный курс']),
      transaction: str(r['Трансакция']),
      comment: str(r['Комментарий к платежу']) || null,
      status: str(r['Статус оплаты']),
    };
  });
}

export interface UBooking {
  clientName: string;
  phones: string[];
  createdAt: Date;
  complex: string;
  block: string;
  apartmentNumber: string;
  /** «Оставшийся период», дней — в Uysot ненадёжен, только для справки */
  period: number;
  agreedAmount: number;
  prepayment: number;
  manager: string;
  /** «Активный», «Отменено», «Контракт заключен» */
  status: string;
}

export function parseBookings(sheet: Sheet): UBooking[] {
  return sheet.rows.map((r) => {
    const { complex, block } = splitComplex(r['Название комплекса']);
    const createdAt = parseDateTime(r['Дата']);
    if (!createdAt) {
      throw new Error(`Бронь ${str(r['Клиент'])}: не разобрана дата`);
    }
    return {
      clientName: cleanName(str(r['Клиент'])),
      phones: parsePhones(r['Номер клиента']),
      createdAt,
      complex,
      block,
      apartmentNumber: str(r['Номер дома']),
      period: Math.round(num(r['Оставшийся период'])),
      agreedAmount: num(r['Согласованная сумма']),
      prepayment: num(r['Предварительная оплата']),
      manager: str(r['Ответственный сотрудник']),
      status: str(r['Статус']),
    };
  });
}

export interface UDebt {
  contractNumber: string;
  uid: string;
  complex: string;
  block: string;
  apartmentNumber: string;
  delayDays: number;
  initialDebt: number;
  monthlyDebt: number;
  total: number;
  penalty: number;
  status: string;
}

export function parseDebts(sheet: Sheet): UDebt[] {
  return sheet.rows.map((r) => ({
    contractNumber: str(r['Контракт номер']),
    uid: str(r['Номер платежа по контракту']),
    complex: stripComma(r['Жилой комплекс']),
    block: stripComma(r['Название здания']),
    apartmentNumber: stripComma(r['Номер квартиры']),
    delayDays: Math.round(num(r['Общая задержка'] ?? r['Задерживать'])),
    initialDebt: num(r['Задолженность по первоначальному платежу']),
    monthlyDebt: num(r['Задолженность по ежемесячным платежам']),
    total: num(r['Сумма долга']),
    penalty: num(r['Пения']),
    status: str(r['Состояние контракта']),
  }));
}

/**
 * Итоговые строки под таблицей: ["USD", 1, 2, …] / ["UZS", …]. Возвращает
 * первую числовую колонку после метки валюты для каждой валюты — достаточно
 * для сверки количества денег.
 */
export function currencyTotals(
  tail: Cell[][],
): Partial<Record<UCurrency, number[]>> {
  const out: Partial<Record<UCurrency, number[]>> = {};
  for (const r of tail) {
    const cells = r.filter((c) => c !== null && c !== '');
    const label = str(cells[0]);
    if ((label === 'USD' || label === 'UZS') && !out[label]) {
      out[label] = cells.slice(1).map((c) => num(c));
    }
  }
  return out;
}

export type ParsedRow = Row;
