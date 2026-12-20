import {
  ApartmentStatus,
  BookingStatus,
  ContractStatus,
  Currency,
  CustomerPaymentType,
  CustomerType,
  PayMethod,
  PaymentMethod,
  RenovationState,
} from '@prisma/client';
import {
  cleanName,
  normName,
  splitPassport,
  UApartment,
  UBooking,
  UClient,
  UContract,
  UContractTotals,
  UPayment,
} from './parse';

/**
 * План импорта: что и куда записать. Строится только из разобранных выгрузок
 * и параметров, без базы, поэтому его можно показать отчётом до записи
 * (режим по умолчанию) и проверить тестами.
 */

const DAY_MS = 86_400_000;

export interface ScheduleRow {
  dueDate: Date;
  amount: number;
  kind: 'initial' | 'monthly';
}

export interface PlanInput {
  apartments: UApartment[];
  clients: UClient[];
  contracts: UContract[];
  contractTotals: UContractTotals[];
  payments: UPayment[];
  bookings: UBooking[];
  /** Графики платежей по uid договора; null — графиков нет */
  schedules: Map<string, ScheduleRow[]> | null;
  /** Название ЖК в Uysot → id проекта в Oson Uy */
  projects: Map<string, number>;
  /** Куда положить клиентов без договоров, броней и платежей */
  leadsProjectId: number;
  /** Курс USD по умолчанию (сумов за 1 USD) */
  usdRate: number;
  /** Момент импорта: от него считается срок действующих броней */
  now: Date;
  /** Сколько дней оставить действующим броням после импорта */
  bookingDays: number;
  /** Имя сотрудника (normName) → id разработчика-участника проекта */
  managers: Map<string, number>;
  /** Явные замены блоков: "Avenue Plaza|2-Blok" → "2-Blokx" */
  blockAliases?: Map<string, string>;
}

export interface PlanApartment {
  key: string;
  projectId: number;
  complex: string;
  sectionKey: string;
  number: string;
  floor: number;
  rooms: number;
  areaSqm: number;
  priceUzs: bigint | null;
  pricePerM2Uzs: bigint | null;
  renovationState: RenovationState;
  status: ApartmentStatus;
  uysotState: string;
  /** Квартира создана по данным договора: в списке квартир Uysot её нет */
  synthetic: boolean;
  crmMetadata: Record<string, unknown>;
}

export interface PlanCustomer {
  ref: string;
  projectId: number;
  clientId: number;
  type: CustomerType;
  name: string;
  phone: string;
  extraPhones: string[];
  passportSeries: string | null;
  passportNumber: string | null;
  pinfl: string | null;
  inn: string | null;
  birthDate: Date | null;
  address: string | null;
  region: string | null;
  /** Квартира последнего действующего договора (ключ квартиры) */
  apartmentKey: string | null;
  createdAt: Date;
  notes: string | null;
}

export interface PlanScheduleItem {
  dueDate: Date;
  amount: number;
}

export interface PlanContract {
  ref: string;
  uid: string;
  uysotNumber: string;
  projectId: number;
  number: string;
  apartmentKey: string;
  customerRef: string;
  managerId: number | null;
  managerName: string;
  status: ContractStatus;
  uysotStatus: string;
  paymentMethod: PaymentMethod;
  currency: Currency;
  exchangeRate: number | null;
  totalAmount: number;
  firstPaymentAmount: number;
  monthlyAmount: number | null;
  discountAmount: number;
  discountPercent: number;
  pricePerM2: number | null;
  termMonths: number;
  paymentDay: number;
  contractDate: Date;
  notes: string;
  schedule: PlanScheduleItem[];
  hasSchedule: boolean;
}

export interface PlanPayment {
  ref: string;
  projectId: number;
  customerRef: string;
  contractUid: string | null;
  currency: Currency;
  amount: number;
  exchangeRate: number | null;
  contractAmount: number;
  amountUzs: number;
  paidAt: Date;
  type: CustomerPaymentType;
  method: PayMethod;
  comment: string | null;
  /** Для сверки: как платёж выглядел в Uysot */
  uysot: { no: string; method: string; purpose: string; transaction: string };
}

export interface PlanBooking {
  ref: string;
  projectId: number;
  apartmentKey: string;
  customerRef: string;
  managerId: number | null;
  status: BookingStatus;
  days: number;
  expiresAt: Date;
  createdAt: Date;
  comment: string | null;
  contractUid: string | null;
  releasedAt: Date | null;
  releaseReason: string | null;
}

export interface Plan {
  apartments: PlanApartment[];
  customers: PlanCustomer[];
  contracts: PlanContract[];
  payments: PlanPayment[];
  bookings: PlanBooking[];
  /** Баланс клиента по Uysot и по плану — для сверки */
  balances: {
    clientName: string;
    uysot: number;
    planned: number;
    currency: Currency;
  }[];
  skipped: { what: string; reason: string }[];
  warnings: string[];
}

// ─── Справочники ──────────────────────────────────────────────────────────────

const CONTRACT_STATUS: Record<string, ContractStatus> = {
  Начальный: 'ACTIVE',
  Активный: 'ACTIVE',
  Завершенный: 'COMPLETED',
  Отменено: 'CANCELED',
};

/** Способ оплаты Uysot → касса Oson Uy. */
export function mapPayMethod(label: string): PayMethod | null {
  const s = label.toLowerCase();
  if (/баланс/.test(s)) return 'BALANCE';
  if (/налич/.test(s)) return 'CASH';
  if (/банк/.test(s)) return 'BANK';
  if (/карт|терминал/.test(s)) return 'TERMINAL';
  if (/перевод|p2p|payme|click|apelsin|uzum|uysot pay/.test(s)) return 'P2P';
  return null;
}

/**
 * Валюта платежа. В выгрузке нет колонки валюты: «Количество» — сумма в
 * валюте платежа, «Сумма обмена» — в другой валюте по «Обменному курсу».
 * Смотрим, в какую сторону сходится пересчёт.
 */
export function paymentCurrency(
  p: Pick<UPayment, 'amount' | 'exchanged' | 'rate'>,
  fallback: Currency,
): Currency {
  // Курс 1 (или пустой) — пересчёта не было: сумма в валюте договора
  if (!(p.rate > 100) || !(p.exchanged > 0) || !(p.amount > 0)) return fallback;
  const usdToUzs = Math.abs(p.amount * p.rate - p.exchanged) / p.exchanged;
  const uzsToUsd = Math.abs(p.amount / p.rate - p.exchanged) / p.exchanged;
  if (Math.min(usdToUzs, uzsToUsd) > 0.02) return fallback;
  return usdToUzs <= uzsToUsd ? 'USD' : 'UZS';
}

const round = (v: number, currency: Currency) =>
  currency === 'UZS' ? Math.round(v) : Math.round(v * 100) / 100;
/** Платежи храним с точностью Uysot: бывают суммы с тийинами. */
const round2 = (v: number) => Math.round(v * 100) / 100;

export const aptKey = (complex: string, block: string, number: string) =>
  `${complex}|${block}|${number}`;

/** Самое частое значение (для ежемесячного платежа). */
function mode(values: number[]): number | null {
  if (!values.length) return null;
  const counts = new Map<number, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = values[0];
  for (const [v, n] of counts) if (n > (counts.get(best) ?? 0)) best = v;
  return best;
}

// ─── Клиенты ──────────────────────────────────────────────────────────────────

interface ClientRec {
  id: number;
  name: string;
  norm: string;
  phones: string[];
  src: UClient | null;
  /** Последний (по дате) договор — источник паспорта и адреса */
  latestContract: UContract | null;
  projects: Set<number>;
}

class ClientRegistry {
  private seq = 0;
  readonly all: ClientRec[] = [];
  private byNorm = new Map<string, ClientRec[]>();

  constructor(private readonly warnings: string[]) {}

  private add(name: string, phones: string[], src: UClient | null) {
    const rec: ClientRec = {
      id: ++this.seq,
      name: cleanName(name),
      norm: normName(name),
      phones: [...phones],
      src,
      latestContract: null,
      projects: new Set(),
    };
    this.all.push(rec);
    const list = this.byNorm.get(rec.norm) ?? [];
    list.push(rec);
    this.byNorm.set(rec.norm, list);
    return rec;
  }

  /** Клиенты из списка Uysot; полные дубли (имя + телефон) сливаются. */
  load(clients: UClient[]) {
    for (const c of clients) {
      const same = (this.byNorm.get(normName(c.name)) ?? []).find(
        (r) =>
          r.phones.length > 0 &&
          c.phones.length > 0 &&
          r.phones[0] === c.phones[0],
      );
      if (same) {
        for (const p of c.phones)
          if (!same.phones.includes(p)) same.phones.push(p);
        continue;
      }
      this.add(c.name, c.phones, c);
    }
  }

  /**
   * Клиент по имени и телефонам: совпадение имени и хотя бы одного телефона;
   * иначе единственный клиент с таким именем; иначе новый клиент.
   * У Uysot один «служебный» телефон бывает у десятков клиентов, поэтому
   * по одному телефону без имени не сопоставляем.
   */
  find(name: string, phones: string[], context: string): ClientRec {
    const norm = normName(name);
    const candidates = this.byNorm.get(norm) ?? [];
    const byPhone = candidates.find((r) =>
      r.phones.some((p) => phones.includes(p)),
    );
    if (byPhone) {
      for (const p of phones)
        if (!byPhone.phones.includes(p)) byPhone.phones.push(p);
      return byPhone;
    }
    if (candidates.length === 1) {
      for (const p of phones)
        if (!candidates[0].phones.includes(p)) candidates[0].phones.push(p);
      return candidates[0];
    }
    if (candidates.length > 1 && !phones.length) {
      // Без телефона: предпочитаем того, у кого есть договоры
      const withContracts = candidates.filter((r) => r.latestContract);
      if (withContracts.length === 1) return withContracts[0];
      this.warnings.push(
        `${context}: клиентов «${name}» несколько, телефона нет — взят первый`,
      );
      return withContracts[0] ?? candidates[0];
    }
    return this.add(name, phones, null);
  }
}

// ─── Номера договоров ─────────────────────────────────────────────────────────

/**
 * В Uysot номер договора — это номер квартиры с префиксом (AVE-13), поэтому
 * он повторяется в разных блоках и после расторжения. В Oson Uy номер
 * уникален в проекте: повторы получают блок в скобках, а расторгнутые и
 * повторные договоры на ту же квартиру — пометку.
 */
export function assignContractNumbers(
  contracts: {
    uid: string;
    projectId: number;
    uysotNumber: string;
    block: string;
    status: ContractStatus;
    contractDate: Date;
  }[],
): Map<string, string> {
  const out = new Map<string, string>();
  const byProject = new Map<number, typeof contracts>();
  for (const c of contracts) {
    const list = byProject.get(c.projectId) ?? [];
    list.push(c);
    byProject.set(c.projectId, list);
  }
  for (const list of byProject.values()) {
    const byNumber = new Map<string, typeof contracts>();
    for (const c of list) {
      const g = byNumber.get(c.uysotNumber) ?? [];
      g.push(c);
      byNumber.set(c.uysotNumber, g);
    }
    const used = new Set<string>();
    for (const [number, group] of byNumber) {
      const blocks = new Set(group.map((c) => c.block));
      const byBase = new Map<string, typeof contracts>();
      for (const c of group) {
        const base =
          blocks.size > 1 && c.block ? `${number} (${c.block})` : number;
        const g = byBase.get(base) ?? [];
        g.push(c);
        byBase.set(base, g);
      }
      for (const [base, g] of byBase) {
        const ordered = [...g].sort(
          (a, b) =>
            Number(a.status === 'CANCELED') - Number(b.status === 'CANCELED') ||
            a.contractDate.getTime() - b.contractDate.getTime() ||
            a.uid.localeCompare(b.uid),
        );
        let open = 0;
        let canceled = 0;
        for (const c of ordered) {
          let candidate: string;
          if (c.status === 'CANCELED') {
            canceled++;
            candidate =
              open === 0 && canceled === 1 && ordered.length === 1
                ? base
                : `${base} отм.${canceled > 1 ? ` ${canceled}` : ''}`;
          } else {
            open++;
            candidate = open === 1 ? base : `${base} №${open}`;
          }
          while (used.has(candidate)) candidate = `${candidate}-${c.uid}`;
          used.add(candidate);
          out.set(c.uid, candidate);
        }
      }
    }
  }
  return out;
}

// ─── Построение плана ─────────────────────────────────────────────────────────

export function buildPlan(input: PlanInput): Plan {
  const warnings: string[] = [];
  const skipped: Plan['skipped'] = [];
  const projectOf = (complex: string): number => {
    const id = input.projects.get(complex);
    if (id === undefined) {
      throw new Error(
        `ЖК «${complex}» не сопоставлен с проектом Oson Uy (параметр --project "${complex}=<id>")`,
      );
    }
    return id;
  };

  // Валюта проекта — валюта большинства договоров ЖК
  const totalsByUid = new Map(input.contractTotals.map((t) => [t.uid, t]));
  const currencyVotes = new Map<string, Record<Currency, number>>();
  for (const c of input.contracts) {
    const cur = totalsByUid.get(c.uid)?.currency ?? 'UZS';
    const v = currencyVotes.get(c.complex) ?? { UZS: 0, USD: 0 };
    v[cur]++;
    currencyVotes.set(c.complex, v);
  }
  const complexCurrency = (complex: string): Currency => {
    const v = currencyVotes.get(complex);
    return v && v.USD > v.UZS ? 'USD' : 'UZS';
  };

  // ── Квартиры
  const apartments = new Map<string, PlanApartment>();
  const blocksOf = new Map<string, Set<string>>();
  for (const a of input.apartments) {
    const projectId = projectOf(a.complex);
    const cur = complexCurrency(a.complex);
    const price = a.renovated ? a.priceRenovated : a.price;
    const perM2 = a.renovated ? a.pricePerM2Renovated : a.pricePerM2;
    const toUzs = (v: number) =>
      v > 0 ? BigInt(Math.round(cur === 'USD' ? v * input.usdRate : v)) : null;
    const key = aptKey(a.complex, a.block, a.number);
    if (apartments.has(key)) {
      warnings.push(
        `Квартира ${a.complex}, ${a.block}, №${a.number} повторяется в списке — взята первая`,
      );
      continue;
    }
    apartments.set(key, {
      key,
      projectId,
      complex: a.complex,
      sectionKey: a.block,
      number: a.number,
      floor: a.floor,
      rooms: a.rooms,
      areaSqm: a.area,
      priceUzs: toUzs(price),
      pricePerM2Uzs: toUzs(perM2),
      renovationState: a.renovated ? 'WITH_RENOVATION' : 'WITHOUT_RENOVATION',
      status: 'AVAILABLE',
      uysotState: a.stateLabel,
      synthetic: false,
      crmMetadata: {
        uysot: {
          currency: cur,
          price: a.price,
          priceRenovated: a.priceRenovated,
          pricePerM2: a.pricePerM2,
          pricePerM2Renovated: a.pricePerM2Renovated,
          ...(a.terraceArea ? { terraceArea: a.terraceArea } : {}),
        },
      },
    });
    const blocks = blocksOf.get(a.complex) ?? new Set<string>();
    blocks.add(a.block);
    blocksOf.set(a.complex, blocks);
  }

  const aliasWarned = new Set<string>();
  /** Квартира по ЖК, блоку и номеру; переименованный блок ищем по началу названия. */
  const resolveApt = (
    complex: string,
    block: string,
    number: string,
  ): PlanApartment | null => {
    const direct = apartments.get(aptKey(complex, block, number));
    if (direct) return direct;
    const explicit = input.blockAliases?.get(`${complex}|${block}`);
    if (explicit)
      return apartments.get(aptKey(complex, explicit, number)) ?? null;
    const blocks = [...(blocksOf.get(complex) ?? [])];
    if (block && !blocks.includes(block)) {
      const similar = blocks.filter(
        (b) =>
          b.startsWith(block) && apartments.has(aptKey(complex, b, number)),
      );
      if (similar.length === 1) {
        const tag = `${complex}|${block}`;
        if (!aliasWarned.has(tag)) {
          aliasWarned.add(tag);
          warnings.push(
            `Блока «${block}» нет в списке квартир ${complex}: договоры и брони отнесены к блоку «${similar[0]}» (по номеру квартиры)`,
          );
        }
        return apartments.get(aptKey(complex, similar[0], number)) ?? null;
      }
    }
    return null;
  };

  // ── Клиенты
  const registry = new ClientRegistry(warnings);
  registry.load(input.clients);

  // ── Договоры
  const contractsByUid = new Map<string, PlanContract>();
  const contractBlock = new Map<string, string>();
  const contractClient = new Map<string, ClientRec>();
  const seenUid = new Set<string>();
  const payRatesByUid = new Map<string, number>();
  for (const p of [...input.payments].sort(
    (a, b) => a.paidAt.getTime() - b.paidAt.getTime(),
  )) {
    if (p.contractUid && p.rate > 0 && !payRatesByUid.has(p.contractUid)) {
      payRatesByUid.set(p.contractUid, p.rate);
    }
  }
  let missingSchedules = 0;

  for (const c of input.contracts) {
    if (!c.uid) {
      skipped.push({
        what: `Договор ${c.number}`,
        reason: 'нет номера платежа по договору (uid)',
      });
      continue;
    }
    if (seenUid.has(c.uid)) {
      warnings.push(
        `Договор ${c.number} (uid ${c.uid}) повторяется в выгрузке — взят первый`,
      );
      continue;
    }
    seenUid.add(c.uid);
    const projectId = projectOf(c.complex);
    let apt = resolveApt(c.complex, c.block, c.apartmentNumber);
    if (!apt) {
      // Квартиры нет в списке (удалена или переименована) — создаём по договору
      const key = aptKey(c.complex, c.block, c.apartmentNumber);
      apt = apartments.get(key) ?? {
        key,
        projectId,
        complex: c.complex,
        sectionKey: c.block,
        number: c.apartmentNumber,
        floor: c.floor,
        rooms: c.rooms,
        areaSqm: c.area,
        priceUzs: null,
        pricePerM2Uzs: null,
        renovationState: c.renovated ? 'WITH_RENOVATION' : 'WITHOUT_RENOVATION',
        status: 'UNAVAILABLE',
        uysotState: '',
        synthetic: true,
        crmMetadata: { uysot: { createdFromContract: c.uid } },
      };
      if (!apartments.has(key)) {
        apartments.set(key, apt);
        warnings.push(
          `Квартиры ${c.complex}, ${c.block}, №${c.apartmentNumber} нет в списке Uysot — создана по договору ${c.number}`,
        );
      }
    }

    const client = registry.find(c.clientName, c.phones, `Договор ${c.number}`);
    client.projects.add(projectId);
    if (!client.latestContract || client.latestContract.date < c.date) {
      client.latestContract = c;
    }
    contractClient.set(c.uid, client);
    contractBlock.set(c.uid, apt.sectionKey);

    const currency =
      totalsByUid.get(c.uid)?.currency ?? complexCurrency(c.complex);
    const status = CONTRACT_STATUS[c.status];
    if (!status) {
      throw new Error(`Договор ${c.number}: неизвестный статус «${c.status}»`);
    }
    const total = round(c.agreedAmount, currency);
    const first = Math.min(round(c.initialPayment, currency), total);

    const rows = input.schedules?.get(c.uid) ?? null;
    const monthly = (rows ?? [])
      .filter((r) => r.kind === 'monthly' && r.amount > 0)
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())
      .map((r) => ({ dueDate: r.dueDate, amount: round(r.amount, currency) }));
    if (rows) {
      const initialSum = rows
        .filter((r) => r.kind === 'initial')
        .reduce((s, r) => s + r.amount, 0);
      const scheduleSum = monthly.reduce((s, r) => s + r.amount, 0) + first;
      if (
        rows.some((r) => r.kind === 'initial') &&
        Math.abs(initialSum - first) > 0.01
      ) {
        warnings.push(
          `Договор ${c.number} (${c.uid}): взнос по графику ${initialSum} ≠ взнос в договоре ${first}`,
        );
      }
      if (Math.abs(scheduleSum - total) > (currency === 'UZS' ? 1 : 0.01)) {
        warnings.push(
          `Договор ${c.number} (${c.uid}): взнос + график = ${round(scheduleSum, currency)}, сумма договора ${total}`,
        );
      }
    } else if (status === 'ACTIVE' && first < total) {
      missingSchedules++;
    }

    const rate =
      currency === 'USD' ? (payRatesByUid.get(c.uid) ?? input.usdRate) : null;
    const notes = [
      `Импорт из Uysot: договор ${c.number}, номер платежа ${c.uid}`,
      c.status === 'Начальный' ? 'Статус в Uysot: Начальный' : null,
      c.manager && !input.managers.has(normName(c.manager))
        ? `Ответственный в Uysot: ${c.manager}`
        : null,
      c.description,
      c.cancelReason ? `Причина расторжения: ${c.cancelReason}` : null,
    ].filter(Boolean);

    contractsByUid.set(c.uid, {
      ref: `uysot:contract:${c.uid}`,
      uid: c.uid,
      uysotNumber: c.number,
      projectId,
      number: c.number,
      apartmentKey: apt.key,
      customerRef: '', // ниже, когда клиенты разложены по проектам
      managerId: input.managers.get(normName(c.manager)) ?? null,
      managerName: c.manager,
      status,
      uysotStatus: c.status,
      paymentMethod: first >= total && total > 0 ? 'FULL' : 'INSTALLMENT',
      currency,
      exchangeRate: rate,
      totalAmount: total,
      firstPaymentAmount: first,
      monthlyAmount: mode(monthly.map((m) => m.amount)),
      discountAmount: round(c.discountAmount, currency),
      discountPercent: Math.round(c.discountPercent * 100) / 100,
      pricePerM2: c.area > 0 ? round(total / c.area, currency) : null,
      termMonths: Math.max(1, monthly.length),
      paymentDay: (monthly[0]?.dueDate ?? c.date).getUTCDate(),
      contractDate: c.date,
      notes: notes.join('\n'),
      schedule: monthly,
      hasSchedule: rows !== null,
    });
  }
  if (missingSchedules) {
    warnings.push(
      `Нет графика платежей у ${missingSchedules} действующих договоров в рассрочке: просрочка по ним будет считаться только по первоначальному взносу`,
    );
  }

  const numbers = assignContractNumbers(
    [...contractsByUid.values()].map((c) => ({
      uid: c.uid,
      projectId: c.projectId,
      uysotNumber: c.uysotNumber,
      block: contractBlock.get(c.uid) ?? '',
      status: c.status,
      contractDate: c.contractDate,
    })),
  );
  for (const c of contractsByUid.values())
    c.number = numbers.get(c.uid) ?? c.number;

  // ── Платежи
  const payments: PlanPayment[] = [];
  const paymentClient = new Map<PlanPayment, ClientRec>();
  const refCount = new Map<string, number>();
  const balanceCredits: {
    p: UPayment;
    client: ClientRec;
    projectId: number;
    currency: Currency;
  }[] = [];
  for (const p of input.payments) {
    if (/отмен/i.test(p.status)) {
      skipped.push({
        what: `Платёж №${p.no} от ${p.paidAt.toISOString().slice(0, 10)}`,
        reason: 'отменён в Uysot',
      });
      continue;
    }
    const contract = p.contractUid
      ? contractsByUid.get(p.contractUid)
      : undefined;
    if (p.contractUid && !contract) {
      skipped.push({
        what: `Платёж №${p.no} (${p.amount}) по договору ${p.contractNumber}`,
        reason: `договор ${p.contractUid} не найден в выгрузке договоров`,
      });
      continue;
    }
    const client = contract
      ? contractClient.get(contract.uid)
      : registry.find(p.clientName, [], `Платёж №${p.no}`);
    const projectId =
      contract?.projectId ??
      input.projects.get(p.complex) ??
      [...client.projects][0] ??
      input.leadsProjectId;
    client.projects.add(projectId);

    const contractCur = contract?.currency ?? complexCurrency(p.complex);
    const currency = paymentCurrency(p, contractCur);
    const amount = round2(p.amount);
    const rate =
      p.rate > 0 ? p.rate : (contract?.exchangeRate ?? input.usdRate);
    const amountUzs =
      currency === 'UZS'
        ? Math.round(amount)
        : Math.round(p.exchanged > 0 ? p.exchanged : amount * rate);
    let contractAmount: number;
    if (currency === contractCur) contractAmount = amount;
    else if (contractCur === 'USD')
      contractAmount = round(
        p.exchanged > 0 ? p.exchanged : amount / rate,
        'USD',
      );
    else contractAmount = round2(p.exchanged > 0 ? p.exchanged : amount * rate);

    const method = mapPayMethod(p.method);
    if (!method) {
      warnings.push(
        `Платёж №${p.no}: неизвестный способ оплаты «${p.method}» — записан как наличные`,
      );
    }
    const isExpense = /затрат|расход/i.test(p.transaction);
    const sign = isExpense ? -1 : 1;
    const baseRef = `uysot:payment:${p.no}:${p.contractUid ?? '-'}:${p.paidAt.toISOString()}:${p.amount}`;
    const dup = refCount.get(baseRef) ?? 0;
    refCount.set(baseRef, dup + 1);
    const ref = dup ? `${baseRef}:${dup + 1}` : baseRef;
    const comment =
      [p.comment, method ? null : `Способ в Uysot: ${p.method}`]
        .filter(Boolean)
        .join('\n') || null;

    const needsRate = currency === 'USD' || contractCur === 'USD';
    const base = {
      ref,
      projectId,
      customerRef: '',
      currency,
      exchangeRate: needsRate ? rate : null,
      paidAt: p.paidAt,
      uysot: {
        no: p.no,
        method: p.method,
        purpose: p.purpose,
        transaction: p.transaction,
      },
    };

    if (contract) {
      const type: CustomerPaymentType = isExpense
        ? 'OTHER'
        : p.prepayment > 0
          ? 'DEPOSIT'
          : 'INSTALLMENT';
      const pay: PlanPayment = {
        ...base,
        contractUid: contract.uid,
        amount: sign * amount,
        contractAmount: sign * contractAmount,
        amountUzs: sign * amountUzs,
        type,
        method: method ?? 'CASH',
        comment: isExpense ? (comment ?? 'Возврат (Uysot)') : comment,
      };
      payments.push(pay);
      paymentClient.set(pay, client);
      continue;
    }

    if (/клиент/i.test(p.purpose) && method === 'BALANCE' && !isExpense) {
      // Зачисление на баланс: обычно деньги расторгнутого договора
      balanceCredits.push({ p, client, projectId, currency });
      continue;
    }
    const pay: PlanPayment = {
      ...base,
      contractUid: null,
      amount: sign * amount,
      contractAmount: sign * amount,
      amountUzs: sign * amountUzs,
      type: /клиент/i.test(p.purpose) ? 'BALANCE' : 'OTHER',
      method: method ?? 'CASH',
      comment:
        comment ??
        (/брон/i.test(p.purpose)
          ? 'Предоплата за бронь (Uysot)'
          : isExpense
            ? 'Выдано клиенту с баланса (Uysot)'
            : null),
    };
    payments.push(pay);
    paymentClient.set(pay, client);
  }

  // Зачисления на баланс: привязываем к расторгнутому договору клиента с такой же оплатой
  const paidByUid = new Map<string, number>();
  for (const pay of payments) {
    if (pay.contractUid && pay.contractAmount > 0) {
      paidByUid.set(
        pay.contractUid,
        (paidByUid.get(pay.contractUid) ?? 0) + pay.contractAmount,
      );
    }
  }
  const refunded = new Set<string>();
  for (const { p, client, projectId, currency } of balanceCredits.sort(
    (a, b) => a.p.paidAt.getTime() - b.p.paidAt.getTime(),
  )) {
    const amount = round2(p.amount);
    const source = [...contractsByUid.values()]
      .filter(
        (c) =>
          c.status === 'CANCELED' &&
          !refunded.has(c.uid) &&
          contractClient.get(c.uid) === client &&
          c.currency === currency &&
          Math.abs((paidByUid.get(c.uid) ?? 0) - amount) < 0.01 &&
          c.contractDate <= p.paidAt,
      )
      .sort((a, b) => b.contractDate.getTime() - a.contractDate.getTime())[0];
    const amountUzs =
      currency === 'UZS'
        ? amount
        : Math.round(p.exchanged > 0 ? p.exchanged : amount * input.usdRate);
    const ref = `uysot:payment:${p.no}:balance:${p.paidAt.toISOString()}:${p.amount}`;
    if (source) {
      refunded.add(source.uid);
      // Как «расторжение с возвратом на баланс»: отрицательный платёж способом BALANCE
      const pay: PlanPayment = {
        ref,
        projectId: source.projectId,
        customerRef: '',
        contractUid: source.uid,
        currency,
        amount: -amount,
        exchangeRate:
          currency === 'USD'
            ? p.rate || source.exchangeRate || input.usdRate
            : null,
        contractAmount: -amount,
        amountUzs: -amountUzs,
        paidAt: p.paidAt,
        type: 'OTHER',
        method: 'BALANCE',
        comment:
          p.comment ?? 'Возврат на баланс клиента при расторжении (Uysot)',
        uysot: {
          no: p.no,
          method: p.method,
          purpose: p.purpose,
          transaction: p.transaction,
        },
      };
      payments.push(pay);
      paymentClient.set(pay, client);
    } else {
      const pay: PlanPayment = {
        ref,
        projectId,
        customerRef: '',
        contractUid: null,
        currency,
        amount,
        exchangeRate: currency === 'USD' ? p.rate || input.usdRate : null,
        contractAmount: amount,
        amountUzs,
        paidAt: p.paidAt,
        type: 'BALANCE',
        method: 'BALANCE',
        comment: p.comment ?? 'Зачисление на баланс клиента (Uysot)',
        uysot: {
          no: p.no,
          method: p.method,
          purpose: p.purpose,
          transaction: p.transaction,
        },
      };
      payments.push(pay);
      paymentClient.set(pay, client);
      warnings.push(
        `Зачисление на баланс №${p.no} (${amount} ${currency}, ${p.clientName}) не связано с расторгнутым договором — записано на баланс без договора`,
      );
    }
  }

  // ── Брони
  const bookings: PlanBooking[] = [];
  const bookingClient = new Map<PlanBooking, ClientRec>();
  const bookingRefs = new Map<string, number>();
  for (const b of input.bookings) {
    const apt = resolveApt(b.complex, b.block, b.apartmentNumber);
    if (!apt) {
      skipped.push({
        what: `Бронь ${b.clientName}: ${b.complex}, ${b.block}, №${b.apartmentNumber} от ${b.createdAt.toISOString().slice(0, 10)} (${b.status})`,
        reason: 'квартира не найдена в списке Uysot',
      });
      continue;
    }
    const client = registry.find(
      b.clientName,
      b.phones,
      `Бронь ${b.clientName}`,
    );
    client.projects.add(apt.projectId);
    let status: BookingStatus;
    let expiresAt: Date;
    let releasedAt: Date | null = null;
    let releaseReason: string | null = null;
    let contractUid: string | null = null;
    if (/актив/i.test(b.status)) {
      status = 'ACTIVE';
      expiresAt = new Date(input.now.getTime() + input.bookingDays * DAY_MS);
    } else if (/контракт|договор/i.test(b.status)) {
      status = 'CONVERTED';
      const contract = [...contractsByUid.values()]
        .filter(
          (c) =>
            c.apartmentKey === apt.key &&
            contractClient.get(c.uid) === client &&
            c.contractDate.getTime() >= b.createdAt.getTime() - DAY_MS,
        )
        .sort((x, y) => x.contractDate.getTime() - y.contractDate.getTime())[0];
      contractUid = contract?.uid ?? null;
      releasedAt = contract?.contractDate ?? b.createdAt;
      expiresAt = new Date(
        b.createdAt.getTime() + Math.max(1, b.period) * DAY_MS,
      );
      if (!contract) {
        warnings.push(
          `Бронь ${b.clientName} (${apt.sectionKey}, №${apt.number}) «Контракт заключен», но договор этого клиента на квартиру не найден`,
        );
      }
    } else {
      status = 'RELEASED';
      releasedAt = b.createdAt;
      releaseReason = 'Отменена в Uysot';
      expiresAt = new Date(
        b.createdAt.getTime() + Math.max(1, b.period) * DAY_MS,
      );
    }
    const days = Math.max(
      1,
      Math.ceil((expiresAt.getTime() - b.createdAt.getTime()) / DAY_MS),
    );
    const baseRef = `uysot:booking:${normName(b.clientName)}|${apt.key}|${b.createdAt.toISOString()}`;
    const n = bookingRefs.get(baseRef) ?? 0;
    bookingRefs.set(baseRef, n + 1);
    const comment =
      [
        b.prepayment > 0 ? `Предоплата в Uysot: ${b.prepayment}` : null,
        b.manager && !input.managers.has(normName(b.manager))
          ? `Ответственный в Uysot: ${b.manager}`
          : null,
        status === 'ACTIVE'
          ? `Срок продлён при импорте из Uysot на ${input.bookingDays} дн.`
          : null,
      ]
        .filter(Boolean)
        .join('\n') || null;
    const booking: PlanBooking = {
      ref: n ? `${baseRef}:${n + 1}` : baseRef,
      projectId: apt.projectId,
      apartmentKey: apt.key,
      customerRef: '',
      managerId: input.managers.get(normName(b.manager)) ?? null,
      status,
      days,
      expiresAt,
      createdAt: b.createdAt,
      comment,
      contractUid,
      releasedAt,
      releaseReason,
    };
    bookings.push(booking);
    bookingClient.set(booking, client);
  }

  // ── Клиенты по проектам
  const customers: PlanCustomer[] = [];
  const customerRef = (client: ClientRec, projectId: number) =>
    `uysot:client:${client.norm}|${client.phones[0] ?? ''}|${client.id}@${projectId}`;
  const openAptByClientProject = new Map<string, { key: string; date: Date }>();
  for (const c of contractsByUid.values()) {
    if (c.status === 'CANCELED') continue;
    const client = contractClient.get(c.uid);
    const k = `${client.id}@${c.projectId}`;
    const prev = openAptByClientProject.get(k);
    if (!prev || prev.date < c.contractDate) {
      openAptByClientProject.set(k, {
        key: c.apartmentKey,
        date: c.contractDate,
      });
    }
  }
  for (const client of registry.all) {
    const projects = client.projects.size
      ? [...client.projects]
      : [input.leadsProjectId];
    const lc = client.latestContract;
    const passport = splitPassport(lc?.passport ?? '');
    const firstSeen = client.src?.registeredAt ?? lc?.date ?? input.now;
    const legal = Boolean(lc?.inn) && !passport.number;
    const notes = [
      'Импорт из Uysot',
      client.src?.manager
        ? `Ответственный в Uysot: ${client.src.manager}`
        : null,
      client.src?.status ? `Статус в Uysot: ${client.src.status}` : null,
    ]
      .filter(Boolean)
      .join('. ');
    for (const projectId of projects) {
      customers.push({
        ref: customerRef(client, projectId),
        projectId,
        clientId: client.id,
        type: legal ? 'LEGAL' : 'INDIVIDUAL',
        name: client.name,
        phone: client.phones[0] ?? '',
        extraPhones: client.phones.slice(1),
        passportSeries: passport.series,
        passportNumber: passport.number,
        pinfl: lc?.pinfl ?? null,
        inn: lc?.inn ?? null,
        birthDate: client.src?.birthDate ?? null,
        address: lc?.address ?? null,
        region: client.src?.region ?? null,
        apartmentKey:
          openAptByClientProject.get(`${client.id}@${projectId}`)?.key ?? null,
        createdAt: firstSeen,
        notes,
      });
    }
    if (!client.phones.length) {
      warnings.push(`Клиент «${client.name}»: нет телефона`);
    }
  }
  for (const c of contractsByUid.values()) {
    c.customerRef = customerRef(contractClient.get(c.uid), c.projectId);
  }
  for (const [pay, client] of paymentClient) {
    pay.customerRef = customerRef(client, pay.projectId);
  }
  for (const [b, client] of bookingClient) {
    b.customerRef = customerRef(client, b.projectId);
  }

  // ── Статусы квартир: договор → бронь → состояние в Uysot
  const contractsByApt = new Map<string, PlanContract[]>();
  for (const c of contractsByUid.values()) {
    const list = contractsByApt.get(c.apartmentKey) ?? [];
    list.push(c);
    contractsByApt.set(c.apartmentKey, list);
  }
  const activeBookingApts = new Set(
    bookings.filter((b) => b.status === 'ACTIVE').map((b) => b.apartmentKey),
  );
  const UYSOT_STATE: Record<string, ApartmentStatus> = {
    'В продаже': 'AVAILABLE',
    Распроданный: 'SOLD',
    Занятый: 'RESERVED',
  };
  let stateMismatch = 0;
  for (const apt of apartments.values()) {
    const list = contractsByApt.get(apt.key) ?? [];
    const open = list.find((c) => c.status === 'ACTIVE');
    const done = list.find((c) => c.status === 'COMPLETED');
    let status: ApartmentStatus;
    if (open) status = open.paymentMethod === 'FULL' ? 'SOLD' : 'INSTALLMENT';
    else if (done) status = 'SOLD';
    else if (activeBookingApts.has(apt.key)) status = 'RESERVED';
    else
      status = apt.synthetic
        ? 'UNAVAILABLE'
        : (UYSOT_STATE[apt.uysotState] ?? 'UNAVAILABLE');
    apt.status = status;
    const expected = UYSOT_STATE[apt.uysotState];
    const sameKind =
      !expected ||
      expected === status ||
      (expected === 'SOLD' && status === 'INSTALLMENT');
    if (!apt.synthetic && !sameKind) stateMismatch++;
  }
  if (stateMismatch) {
    warnings.push(
      `${stateMismatch} квартир получили статус не как в Uysot (статус берётся из договоров и броней)`,
    );
  }

  // ── Балансы для сверки
  const balanceByClient = new Map<number, Record<Currency, number>>();
  for (const pay of payments) {
    const client = paymentClient.get(pay);
    const b = balanceByClient.get(client.id) ?? { UZS: 0, USD: 0 };
    if (pay.type === 'BALANCE') b[pay.currency] += pay.amount;
    else if (pay.method === 'BALANCE') b[pay.currency] -= pay.amount;
    balanceByClient.set(client.id, b);
  }
  const balances: Plan['balances'] = [];
  for (const client of registry.all) {
    const uysot = client.src?.balance;
    const planned = balanceByClient.get(client.id) ?? { UZS: 0, USD: 0 };
    const cur: Currency = uysot?.currency === 'USD' ? 'USD' : 'UZS';
    const u = uysot?.amount ?? 0;
    if (u !== 0 || planned.UZS !== 0 || planned.USD !== 0) {
      balances.push({
        clientName: client.name,
        uysot: u,
        planned: planned[cur],
        currency: cur,
      });
    }
  }

  return {
    apartments: [...apartments.values()],
    customers,
    contracts: [...contractsByUid.values()],
    payments,
    bookings,
    balances,
    skipped,
    warnings,
  };
}
