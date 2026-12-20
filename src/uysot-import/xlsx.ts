import { Workbook } from 'exceljs';

export type Cell = string | number | boolean | Date | null;
export type Row = Record<string, Cell>;

export interface Sheet {
  /** Заголовки первой строки, как в файле (обрезанные пробелы). */
  header: string[];
  /** Строки данных до первой пустой строки, по заголовкам. */
  rows: Row[];
  /** Всё, что ниже первой пустой строки: в выгрузках Uysot там итоги. */
  tail: Cell[][];
}

/** Значение ячейки exceljs → простое значение (формулы, rich text, ссылки). */
export function plainCell(value: unknown): Cell {
  if (value === null || value === undefined) return null;
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  ) {
    return value;
  }
  if (typeof value === 'object') {
    const v = value as {
      result?: unknown;
      richText?: { text: string }[];
      text?: unknown;
      error?: unknown;
    };
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return plainCell(v.result);
    if ('text' in v) return plainCell(v.text);
    if ('error' in v) return null;
  }
  return null;
}

const isEmpty = (cells: Cell[]) =>
  cells.every((c) => c === null || (typeof c === 'string' && !c.trim()));

/** Разбор листа в строки по заголовкам. Отдельно от чтения файла — для тестов. */
export function toSheet(matrix: Cell[][]): Sheet {
  const [head = [], ...rest] = matrix;
  const header = head.map((h) => (h === null ? '' : String(h).trim()));
  const rows: Row[] = [];
  let i = 0;
  for (; i < rest.length; i++) {
    const cells = rest[i];
    if (isEmpty(cells)) break;
    const row: Row = {};
    header.forEach((h, j) => {
      if (h) row[h] = cells[j] ?? null;
    });
    rows.push(row);
  }
  return { header, rows, tail: rest.slice(i + 1).filter((r) => !isEmpty(r)) };
}

/** Первый лист .xlsx как матрица значений. */
export async function readMatrix(path: string): Promise<Cell[][]> {
  const wb = new Workbook();
  await wb.xlsx.readFile(path);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const width = ws.columnCount;
  const out: Cell[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const cells: Cell[] = [];
    for (let c = 1; c <= width; c++)
      cells.push(plainCell(row.getCell(c).value));
    out[n - 1] = cells;
  });
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
  return out;
}

export async function readSheet(path: string): Promise<Sheet> {
  return toSheet(await readMatrix(path));
}
