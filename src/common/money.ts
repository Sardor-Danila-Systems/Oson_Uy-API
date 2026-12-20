import { Currency, Prisma } from '@prisma/client';

export type DecimalInput = Prisma.Decimal | number | string;

/** Деньги в валюте договора храним как Decimal(18,2). */
export function dec(value: DecimalInput | null | undefined): Prisma.Decimal {
  if (value === null || value === undefined || value === '') {
    return new Prisma.Decimal(0);
  }
  return new Prisma.Decimal(value);
}

/** Округление до 2 знаков (тийины / центы). */
export function round2(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Эквивалент суммы в сумах (целые сумы, BigInt) по курсу.
 * Для UZS курс не нужен; для USD без курса — ошибка вызывающего кода.
 */
export function toUzs(
  amount: DecimalInput,
  currency: Currency,
  rate?: DecimalInput | null,
): bigint {
  const a = dec(amount);
  if (currency === 'UZS') {
    return BigInt(
      a.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0),
    );
  }
  if (rate === null || rate === undefined) {
    throw new Error('Exchange rate is required for USD amounts');
  }
  return BigInt(
    a
      .mul(dec(rate))
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toFixed(0),
  );
}

/** Сумма в сумах (BigInt) → Decimal в валюте договора. */
export function fromUzs(
  amountUzs: bigint | number,
  currency: Currency,
  rate?: DecimalInput | null,
): Prisma.Decimal {
  const a = dec(amountUzs.toString());
  if (currency === 'UZS') return a;
  if (rate === null || rate === undefined || dec(rate).isZero()) {
    throw new Error('Exchange rate is required for USD amounts');
  }
  return round2(a.div(dec(rate)));
}

/** Делит сумму на n частей с `places` знаками; остаток уходит в последнюю часть. */
export function splitEven(
  total: Prisma.Decimal,
  n: number,
  places = 2,
): Prisma.Decimal[] {
  if (n <= 0) return [];
  const part = total.div(n).toDecimalPlaces(places, Prisma.Decimal.ROUND_DOWN);
  const parts = Array.from({ length: n }, () => part);
  const rest = total.sub(part.mul(n));
  parts[n - 1] = parts[n - 1].add(rest);
  return parts;
}

/** Знаков после запятой: сумы целые, доллары до центов. */
export function currencyPlaces(currency: Currency): number {
  return currency === 'UZS' ? 0 : 2;
}

/** Округление до знаков валюты (половина — вверх). */
export function roundTo(
  value: Prisma.Decimal,
  currency: Currency,
): Prisma.Decimal {
  return value.toDecimalPlaces(
    currencyPlaces(currency),
    Prisma.Decimal.ROUND_HALF_UP,
  );
}

/**
 * Перевод суммы между UZS и USD по курсу (сумов за 1 USD),
 * с округлением до знаков целевой валюты.
 */
export function convert(
  amount: DecimalInput,
  from: Currency,
  to: Currency,
  rate?: DecimalInput | null,
): Prisma.Decimal {
  const a = dec(amount);
  if (from === to) return roundTo(a, to);
  if (rate === null || rate === undefined || dec(rate).lte(0)) {
    throw new Error('Exchange rate is required to convert UZS ↔ USD');
  }
  const r = dec(rate);
  return roundTo(from === 'USD' ? a.mul(r) : a.div(r), to);
}
