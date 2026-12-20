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
  normName,
  parseDate,
  parseDateTime,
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
  /** Графики, которые не удалось сопоставить с договорами */
  scheduleIssues: string[];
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

/** Строка графика в файле: дата, сумма, вид ("initial" — первый взнос) */
type RawRow = [string, number, string?];

/** График одного договора, скачанный скриптом scripts/uysot-schedules.browser.js */
export interface ApiSchedule {
  /** Внутренний id договора в Uysot (не совпадает с «Номером платежа по договору») */
  id: number;
  number: string;
  /** Дата договора как в Uysot: "16.12.2026 15:55" */
  created: string;
  complex: string;
  block: string;
  flat: string;
  /** Согласованная сумма договора */
  amount: number;
  status: string;
  rows: RawRow[];
}

export interface ScheduleFile {
  /** Графики по «Номеру платежа по договору» */
  byUid: Map<string, ScheduleRow[]>;
  /** Графики из браузерного скрипта: сопоставляются с договорами после чтения выгрузки */
  api: ApiSchedule[];
  /** Договоры, графики которых скрипт не смог скачать */
  failed: string[];
}

function toRows(label: string, rows: RawRow[]): ScheduleRow[] {
  return rows.map(([date, amount, kind], i) => {
    const dueDate = parseDate(date);
    if (!dueDate || typeof amount !== 'number') {
      throw new Error(
        `Файл графиков: договор ${label}, строка ${i + 1} не разобрана`,
      );
    }
    return {
      dueDate,
      amount,
      kind: kind === 'initial' ? 'initial' : 'monthly',
    };
  });
}

/**
 * Графики платежей (JSON). Поддерживаются два формата:
 *   { "contracts": { "<uid договора>": [["2026-12-16", 327634000, "initial"], ["2027-01-16", 12000000, "monthly"], …] } }
 *     uid — «Номер платежа по договору» из выгрузки договоров;
 *   { "source": "uysot-api", "items": [{ id, number, created, complex, block, flat, amount, status, rows }] }
 *     файл, который скачивает scripts/uysot-schedules.browser.js.
 */
export function parseScheduleFile(json: string): ScheduleFile {
  const data = JSON.parse(json) as {
    contracts?: Record<string, RawRow[]>;
    items?: ApiSchedule[];
    failed?: string[];
  };
  if (data && Array.isArray(data.items)) {
    for (const it of data.items) toRows(it.number, it.rows ?? []);
    return {
      byUid: new Map(),
      api: data.items,
      failed: Array.isArray(data.failed) ? data.failed : [],
    };
  }
  if (!data || typeof data.contracts !== 'object') {
    throw new Error('Файл графиков: нет поля "contracts" или "items"');
  }
  const byUid = new Map<string, ScheduleRow[]>();
  for (const [uid, rows] of Object.entries(data.contracts)) {
    if (Array.isArray(rows)) byUid.set(uid, toRows(uid, rows));
  }
  return { byUid, api: [], failed: [] };
}

/** Графики по «Номеру платежа по договору» (формат "contracts"). */
export function parseSchedules(json: string): Map<string, ScheduleRow[]> {
  return parseScheduleFile(json).byUid;
}

/**
 * Сопоставляет графики из браузерного скрипта с договорами выгрузки.
 * В API Uysot нет «Номера платежа по договору», поэтому ищем договор по
 * дате и времени, ЖК, блоку и квартире; при совпадении нескольких берём
 * неотменённый, затем с той же суммой.
 */
export function matchApiSchedules(
  items: ApiSchedule[],
  contracts: UContract[],
): { schedules: Map<string, ScheduleRow[]>; issues: string[] } {
  const key = (date: Date, complex: string, block: string, flat: string) =>
    [date.getTime(), normName(complex), normName(block), normName(flat)].join(
      '|',
    );
  const byKey = new Map<string, UContract[]>();
  for (const c of contracts) {
    const k = key(c.date, c.complex, c.block, c.apartmentNumber);
    byKey.set(k, [...(byKey.get(k) ?? []), c]);
  }
  const schedules = new Map<string, ScheduleRow[]>();
  const issues: string[] = [];
  for (const it of items) {
    const date = parseDateTime(it.created);
    let found = date
      ? (byKey.get(key(date, it.complex, it.block, String(it.flat))) ?? [])
      : [];
    if (found.length > 1) {
      const open = found.filter((c) => c.status !== 'Отменено');
      if (open.length) found = open;
    }
    if (found.length > 1) {
      found = found.filter((c) => Math.abs(c.agreedAmount - it.amount) < 0.01);
    }
    const label = `${it.number} от ${it.created} (${it.complex}, ${it.block}, №${it.flat})`;
    if (found.length !== 1) {
      issues.push(
        `График договора ${label} не загружен: ${
          found.length
            ? 'подходит несколько договоров'
            : 'договора нет в выгрузке'
        }`,
      );
      continue;
    }
    if (schedules.has(found[0].uid)) {
      issues.push(`График договора ${label} повторяется в файле — взят первый`);
      continue;
    }
    schedules.set(found[0].uid, toRows(it.number, it.rows ?? []));
  }
  return { schedules, issues };
}

/** Все выгрузки из папки: тип файла определяется по заголовкам. */
export async function loadExports(dir: string): Promise<LoadedExports> {
  const sheets = new Map<ExportKind, { file: string; sheet: Sheet }>();
  const files: LoadedExports['files'] = [];
  let scheduleFile: ScheduleFile | null = null;

  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (/\.json$/i.test(name)) {
      scheduleFile = parseScheduleFile(readFileSync(path, 'utf8'));
      files.push({
        kind: 'schedules',
        file: name,
        rows: scheduleFile.byUid.size + scheduleFile.api.length,
      });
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

  const contracts = parseContracts(get('contracts'));
  let schedules: Map<string, ScheduleRow[]> | null = null;
  const scheduleIssues: string[] = [];
  if (scheduleFile) {
    schedules = scheduleFile.byUid;
    if (scheduleFile.api.length) {
      const m = matchApiSchedules(scheduleFile.api, contracts);
      schedules = m.schedules;
      scheduleIssues.push(...m.issues);
    }
    for (const f of scheduleFile.failed)
      scheduleIssues.push(`График не скачан из Uysot: ${f}`);
  }

  return {
    files,
    apartments: parseApartments(get('apartments')),
    clients: parseClients(get('clients')),
    contracts,
    contractTotals: parseContractTotals(get('contractTotals')),
    payments: parsePayments(get('payments')),
    bookings: parseBookings(get('bookings')),
    debts: get('debts') ? parseDebts(get('debts')) : [],
    schedules,
    scheduleIssues,
    tails,
  };
}
