import { Injectable, Logger } from '@nestjs/common';

export interface UsdRate {
  /** Дата курса ЦБ в формате YYYY-MM-DD */
  date: string;
  /** Сумов за 1 USD */
  rate: number;
  source: 'CBU';
}

/**
 * Официальный курс USD Центрального банка Узбекистана (cbu.uz).
 * Используется как подсказка в формах договора и платежа; курс всегда можно поправить вручную.
 */
@Injectable()
export class ExchangeRateService {
  private readonly logger = new Logger(ExchangeRateService.name);
  private readonly cache = new Map<string, UsdRate>();

  async usd(date?: string): Promise<UsdRate | null> {
    const day = this.normalizeDate(date);
    const cached = this.cache.get(day);
    if (cached) return cached;

    const url = `https://cbu.uz/ru/arkhiv-kursov-valyut/json/USD/${day}/`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as Array<{
        Rate?: string;
        Date?: string;
      }>;
      const row = Array.isArray(body) ? body[0] : undefined;
      const rate = Number(String(row?.Rate ?? '').replace(',', '.'));
      if (!row || !Number.isFinite(rate) || rate <= 0) {
        throw new Error('Unexpected CBU response');
      }
      // CBU отдаёт дату как DD.MM.YYYY
      const [dd, mm, yyyy] = String(row.Date ?? '').split('.');
      const result: UsdRate = {
        date: yyyy && mm && dd ? `${yyyy}-${mm}-${dd}` : day,
        rate,
        source: 'CBU',
      };
      this.cache.set(day, result);
      return result;
    } catch (err) {
      this.logger.warn(`CBU rate for ${day} unavailable: ${String(err)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private normalizeDate(date?: string): string {
    const d = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined;
    // Ташкент UTC+5
    return d ?? new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
  }
}
