import { Prisma } from '@prisma/client';
import { dec, fromUzs, splitEven, toUzs } from './money';

describe('money', () => {
  it('converts USD to whole sums by rate', () => {
    expect(toUzs(dec('1000.50'), 'USD', dec('12850.25'))).toBe(12856675n);
  });

  it('keeps UZS amounts as whole sums', () => {
    expect(toUzs(dec('150000000'), 'UZS')).toBe(150000000n);
    expect(toUzs(dec('100.5'), 'UZS')).toBe(101n);
  });

  it('requires a rate for USD', () => {
    expect(() => toUzs(dec(1), 'USD', null)).toThrow();
  });

  it('converts sums back to USD with cents', () => {
    expect(fromUzs(12856675n, 'USD', dec('12850.25')).toFixed(2)).toBe(
      '1000.50',
    );
  });

  it('splits UZS into whole parts with the rest in the last month', () => {
    const parts = splitEven(new Prisma.Decimal(100_000_000), 7, 0);
    expect(parts.map((p) => p.toFixed(0))).toEqual([
      '14285714',
      '14285714',
      '14285714',
      '14285714',
      '14285714',
      '14285714',
      '14285716',
    ]);
    expect(parts.reduce((a, b) => a.add(b)).toFixed(0)).toBe('100000000');
  });

  it('splits USD into cents', () => {
    const parts = splitEven(new Prisma.Decimal('1000'), 3, 2);
    expect(parts.map((p) => p.toFixed(2))).toEqual([
      '333.33',
      '333.33',
      '333.34',
    ]);
  });
});
