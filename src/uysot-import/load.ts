import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  detectKind,
  ExportKind,
  parseApartments,
  parseBookings,
  parseClients,
  parseContracts,
  parseContractTotals,
  parseDate,
  parseDebts,
  parsePayments,
  UApartment,
  UBooking,
  UClient,
  UContract,
  UContractTotals,
  UDebt,
  UPayment,
} from './parse';
import { ScheduleRow } from './plan';
import { Cell, readSheet, Sheet } from './xlsx';

export interface LoadedExports {
  files: {
    kind: ExportKind | 'schedules' | null;
    file: string;
    rows: number;
  }[];
  apartments: UApartment[];
  clients: UClient[];
  contracts: UContract[];
  contractTotals: UContractTotals[];
  payments: UPayment[];
  bookings: UBooking[];
  debts: UDebt[];
  schedules: Map<string, ScheduleRow[]> | null;
  /** Итоговые строки под таблицами — для сверки */
  tails: Partial<Record<ExportKind, Cell[][]>>;
}

const REQUIRED: ExportKind[] = [
  'apartments',
  'clients',
  'contracts',
  'contractTotals',
  'payments',
  'bookings',
];

/**
 * Графики платежей. Формат файла (JSON):
 *   { "contracts": { "<uid договора>": [["2026-12-16", 327634000, "initial"], ["2027-01-16", 12000000, "monthly"], …] } }
 * uid — «Номер платежа по договору» из выгрузки договоров.
 */
export function parseSchedules(json: string): Map<string, ScheduleRow[]> {
  const data = JSON.parse(json) as {
    contracts?: Record<string, [string, number, string?][]>;
  };
  if (!data || typeof data.contracts !== 'object') {
    throw new Error('Файл графиков: нет поля "contracts"');
  }
  const out = new Map<string, ScheduleRow[]>();
  for (const [uid, rows] of Object.entries(data.contracts)) {
    if (!Array.isArray(rows)) continue;
    out.set(
      uid,
      rows.map(([date, amount, kind], i) => {
        const dueDate = parseDate(date);
        if (!dueDate || typeof amount !== 'number') {
          throw new Error(
            `Файл графиков: договор ${uid}, строка ${i + 1} не разобрана`,
          );
        }
        return {
          dueDate,
          amount,
          kind: kind === 'initial' ? 'initial' : 'monthly',
        };
      }),
    );
  }
  return out;
}

/** Все выгрузки из папки: тип файла определяется по заголовкам. */
export async function loadExports(dir: string): Promise<LoadedExports> {
  const sheets = new Map<ExportKind, { file: string; sheet: Sheet }>();
  const files: LoadedExports['files'] = [];
  let schedules: Map<string, ScheduleRow[]> | null = null;

  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (/\.json$/i.test(name)) {
      schedules = parseSchedules(readFileSync(path, 'utf8'));
      files.push({ kind: 'schedules', file: name, rows: schedules.size });
      continue;
    }
    if (!/\.xlsx$/i.test(name) || name.startsWith('~$')) continue;
    const sheet = await readSheet(path);
    const kind = detectKind(sheet.header);
    files.push({ kind, file: name, rows: sheet.rows.length });
    if (!kind) continue;
    const prev = sheets.get(kind);
    if (prev) {
      // Одна и та же выгрузка, скачанная дважды, — берём ту, где больше строк
      if (prev.sheet.rows.length >= sheet.rows.length) continue;
    }
    sheets.set(kind, { file: name, sheet });
  }

  const missing = REQUIRED.filter((k) => !sheets.has(k));
  if (missing.length) {
    throw new Error(
      `В папке ${dir} не найдены выгрузки: ${missing.join(', ')}. Найдено: ${files
        .map((f) => `${f.file} → ${f.kind ?? 'не узнан'}`)
        .join('; ')}`,
    );
  }
  const get = (k: ExportKind) => sheets.get(k)?.sheet;
  const tails: LoadedExports['tails'] = {};
  for (const [k, v] of sheets) tails[k] = v.sheet.tail;

  return {
    files,
    apartments: parseApartments(get('apartments')),
    clients: parseClients(get('clients')),
    contracts: parseContracts(get('contracts')),
    contractTotals: parseContractTotals(get('contractTotals')),
    payments: parsePayments(get('payments')),
    bookings: parseBookings(get('bookings')),
    debts: get('debts') ? parseDebts(get('debts')) : [],
    schedules,
    tails,
  };
}
