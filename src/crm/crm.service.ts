import { ForbiddenException, Injectable } from '@nestjs/common';
import { Currency, PayMethod, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { PermissionKey, resolvePermissions } from '../common/permissions';
import {
  FINANCE_SELECT,
  OPEN_STATUSES,
  financeOf,
  overdueItems,
} from '../contracts/contract-finance';
import { dec, toUzs } from '../common/money';
import {
  CrmContractsQuery,
  CrmDebtorsQuery,
  CrmPaymentsQuery,
} from './dto/crm-query.dto';

type Decimal = Prisma.Decimal;

export interface CrmProject {
  id: number;
  name: string;
  permissions: Record<PermissionKey, boolean>;
}

type MoneyByCurrency = Record<Currency, number>;
const zeroByCurrency = (): MoneyByCurrency => ({ UZS: 0, USD: 0 });
const num = (v: Decimal | bigint) => Number(v);
const CASH_METHODS: PayMethod[] = ['CASH', 'TERMINAL', 'P2P', 'BANK'];

/** Конец дня для фильтра «по дату» (включительно). */
function endOfDay(date: string): Date {
  const d = new Date(date);
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) d.setUTCHours(23, 59, 59, 999);
  return d;
}

/**
 * Сквозные разделы CRM по всем проектам застройщика: договоры, платежи,
 * должники. Видны только проекты на тарифе Ultra, где у застройщика есть
 * нужное право (как в разделах внутри проекта).
 */
@Injectable()
export class CrmService {
  constructor(private readonly prisma: PrismaService) {}

  async projects(developerId: number): Promise<CrmProject[]> {
    const members = await this.prisma.projectMember.findMany({
      where: {
        developerId,
        project: {
          subscription: {
            is: { plan: 'ULTIMATE', status: { in: ['ACTIVE', 'TRIAL'] } },
          },
        },
      },
      select: {
        role: true,
        permissions: true,
        project: { select: { id: true, name: true } },
      },
      orderBy: { projectId: 'asc' },
    });
    return members.map((m) => ({
      id: m.project.id,
      name: m.project.name,
      permissions: resolvePermissions(m.role, m.permissions),
    }));
  }

  /** Проекты, доступные с правом `perm` (или один, если задан projectId). */
  private async scope(
    developerId: number,
    perm: PermissionKey | null,
    projectId?: number,
  ) {
    const all = await this.projects(developerId);
    const allowed = all.filter((p) => !perm || p.permissions[perm]);
    if (projectId !== undefined) {
      const one = allowed.filter((p) => p.id === projectId);
      if (!one.length) throw new ForbiddenException('Нет доступа к проекту');
      return one;
    }
    return allowed;
  }

  private searchWhere(search?: string): Prisma.ContractWhereInput {
    const q = search?.trim();
    if (!q) return {};
    const digits = q.replace(/\D/g, '');
    const or: Prisma.ContractWhereInput[] = [
      { number: { contains: q, mode: 'insensitive' } },
      { customer: { name: { contains: q, mode: 'insensitive' } } },
      { apartment: { number: { contains: q, mode: 'insensitive' } } },
    ];
    if (digits.length >= 3) {
      or.push({ customer: { phone: { contains: digits } } });
      or.push({ customer: { extraPhones: { has: digits } } });
      if (digits.length === 9)
        or.push({ customer: { extraPhones: { has: `998${digits}` } } });
      or.push({ customer: { pinfl: { contains: digits } } });
    }
    return { OR: or };
  }

  // ── Договоры ────────────────────────────────────────────────────────────

  async contracts(developerId: number, q: CrmContractsQuery) {
    const projects = await this.scope(developerId, null, q.projectId);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;
    const now = new Date();

    const where: Prisma.ContractWhereInput = {
      projectId: { in: projects.map((p) => p.id) },
      ...(q.status ? { status: q.status } : {}),
      ...(q.currency ? { currency: q.currency } : {}),
      ...(q.from || q.to
        ? {
            contractDate: {
              ...(q.from ? { gte: new Date(q.from) } : {}),
              ...(q.to ? { lte: endOfDay(q.to) } : {}),
            },
          }
        : {}),
      ...this.searchWhere(q.search),
    };

    // Финансы считаем по всем подходящим договорам: нужны итоги и фильтр
    // «с просрочкой», который нельзя выразить в SQL без пересчёта FIFO.
    const rows = await this.prisma.contract.findMany({
      where,
      select: {
        ...FINANCE_SELECT,
        id: true,
        totalPriceUzs: true,
      },
    });
    let enriched = rows.map((c) => ({ c, f: financeOf(c, now) }));
    if (q.overdue) enriched = enriched.filter(({ f }) => f.overdueAmount.gt(0));

    const summary = {
      count: enriched.length,
      overdueCount: 0,
      totalUzs: 0,
      paidUzs: 0,
      remainingUzs: 0,
      overdueUzs: 0,
      byCurrency: {
        UZS: { count: 0, total: 0, paid: 0, remaining: 0, overdue: 0 },
        USD: { count: 0, total: 0, paid: 0, remaining: 0, overdue: 0 },
      },
    };
    for (const { c, f } of enriched) {
      if (c.status === 'CANCELED') continue;
      const b = summary.byCurrency[c.currency];
      b.count++;
      b.total += num(c.totalAmount);
      b.paid += num(f.paidAmount);
      b.remaining += num(f.remainingAmount);
      b.overdue += num(f.overdueAmount);
      summary.totalUzs += num(c.totalPriceUzs);
      summary.paidUzs += num(f.paidUzs);
      summary.remainingUzs += num(f.remainingUzs);
      summary.overdueUzs += num(f.overdueUzs);
      if (f.overdueAmount.gt(0)) summary.overdueCount++;
    }
    for (const b of Object.values(summary.byCurrency)) {
      b.total = Math.round(b.total * 100) / 100;
      b.paid = Math.round(b.paid * 100) / 100;
      b.remaining = Math.round(b.remaining * 100) / 100;
      b.overdue = Math.round(b.overdue * 100) / 100;
    }

    const sort = q.sort ?? 'date';
    enriched.sort((a, b) => {
      if (sort === 'overdue')
        return (
          num(b.f.overdueUzs) - num(a.f.overdueUzs) ||
          b.f.overdueDays - a.f.overdueDays
        );
      if (sort === 'remaining')
        return num(b.f.remainingUzs) - num(a.f.remainingUzs);
      return (
        b.c.contractDate.getTime() - a.c.contractDate.getTime() ||
        b.c.id - a.c.id
      );
    });
    const pageRows = enriched.slice((page - 1) * limit, page * limit);
    const ids = pageRows.map(({ c }) => c.id);
    const details = await this.prisma.contract.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        projectId: true,
        number: true,
        status: true,
        paymentMethod: true,
        currency: true,
        exchangeRate: true,
        totalAmount: true,
        totalPriceUzs: true,
        firstPaymentAmount: true,
        monthlyAmount: true,
        termMonths: true,
        contractDate: true,
        customer: {
          select: { id: true, name: true, phone: true, type: true },
        },
        apartment: {
          select: { id: true, number: true, floor: true, sectionKey: true },
        },
        manager: { select: { id: true, name: true } },
      },
    });
    const byId = new Map(details.map((d) => [d.id, d]));
    const items = pageRows
      .filter(({ c }) => byId.has(c.id))
      .map(({ c, f }) => {
        const d = byId.get(c.id);
        return {
          ...d,
          project: { id: d.projectId, name: names.get(d.projectId) ?? '' },
          ...f,
        };
      });

    return { items, total: enriched.length, page, limit, summary };
  }

  // ── Платежи ─────────────────────────────────────────────────────────────

  async payments(developerId: number, q: CrmPaymentsQuery) {
    const projects = await this.scope(developerId, 'payments', q.projectId);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const page = q.page ?? 1;
    const limit = q.limit ?? 50;

    const s = q.search?.trim();
    const digits = s?.replace(/\D/g, '') ?? '';
    const where: Prisma.CustomerPaymentWhereInput = {
      customer: { projectId: { in: projects.map((p) => p.id) } },
      ...(q.method ? { method: q.method } : {}),
      ...(q.type ? { type: q.type } : {}),
      ...(q.currency ? { currency: q.currency } : {}),
      ...(q.from || q.to
        ? {
            paidAt: {
              ...(q.from ? { gte: new Date(q.from) } : {}),
              ...(q.to ? { lte: endOfDay(q.to) } : {}),
            },
          }
        : {}),
      ...(s
        ? {
            OR: [
              { customer: { name: { contains: s, mode: 'insensitive' } } },
              { contract: { number: { contains: s, mode: 'insensitive' } } },
              { comment: { contains: s, mode: 'insensitive' } },
              ...(digits.length >= 3
                ? [{ customer: { phone: { contains: digits } } }]
                : []),
            ],
          }
        : {}),
    };

    const [items, total, byMethod, byCurrency] = await Promise.all([
      this.prisma.customerPayment.findMany({
        where,
        orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          paidAt: true,
          currency: true,
          amount: true,
          exchangeRate: true,
          amountUzs: true,
          contractAmount: true,
          method: true,
          type: true,
          comment: true,
          balanceSourceId: true,
          createdAt: true,
          customer: {
            select: { id: true, name: true, phone: true, projectId: true },
          },
          contract: { select: { id: true, number: true, currency: true } },
        },
      }),
      this.prisma.customerPayment.count({ where }),
      this.prisma.customerPayment.groupBy({
        by: ['method'],
        where,
        _sum: { amountUzs: true },
        _count: { _all: true },
      }),
      this.prisma.customerPayment.groupBy({
        by: ['currency'],
        where: { ...where, method: { in: CASH_METHODS } },
        _sum: { amount: true },
      }),
    ]);

    const methods = Object.fromEntries(
      [...CASH_METHODS, 'BALANCE' as PayMethod].map((m) => [
        m,
        { sumUzs: 0, count: 0 },
      ]),
    ) as Record<PayMethod, { sumUzs: number; count: number }>;
    for (const g of byMethod) {
      methods[g.method] = {
        sumUzs: num(g._sum.amountUzs ?? 0n),
        count: g._count._all,
      };
    }
    const cash = zeroByCurrency();
    for (const g of byCurrency) cash[g.currency] = num(g._sum.amount ?? dec(0));

    return {
      items: items.map((p) => ({
        ...p,
        project: {
          id: p.customer.projectId,
          name: names.get(p.customer.projectId) ?? '',
        },
      })),
      total,
      page,
      limit,
      summary: {
        count: total,
        /** Поступило в кассы (без оплат с баланса), в сумах, с учётом возвратов. */
        receivedUzs: CASH_METHODS.reduce((s, m) => s + methods[m].sumUzs, 0),
        /** То же в разрезе валют платежей. */
        receivedByCurrency: cash,
        byMethod: methods,
      },
    };
  }

  // ── Должники ────────────────────────────────────────────────────────────

  async debtors(developerId: number, q: CrmDebtorsQuery) {
    const projects = await this.scope(developerId, 'finance', q.projectId);
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const now = new Date();

    const contracts = await this.prisma.contract.findMany({
      where: {
        projectId: { in: projects.map((p) => p.id) },
        status: { in: OPEN_STATUSES },
        ...(q.currency ? { currency: q.currency } : {}),
        ...this.searchWhere(q.search),
      },
      select: {
        ...FINANCE_SELECT,
        payments: {
          select: { amountUzs: true, contractAmount: true, paidAt: true },
        },
        paymentSchedule: {
          select: { id: true, dueDate: true, amount: true, paidAmount: true },
          orderBy: { sortOrder: 'asc' },
        },
        id: true,
        projectId: true,
        number: true,
        totalPriceUzs: true,
        customer: {
          select: { id: true, name: true, phone: true, extraPhones: true },
        },
        apartment: { select: { number: true, sectionKey: true, floor: true } },
        manager: { select: { id: true, name: true } },
      },
    });

    const buckets = { d30: 0, d60: 0, d90: 0, d90p: 0 };
    const byCurrency = zeroByCurrency();
    let totalUzs = 0;
    const minDays = q.minDays ?? 0;
    const uzsOf = (v: Decimal, c: (typeof contracts)[number]) =>
      c.currency === 'USD' && !c.exchangeRate
        ? 0
        : num(toUzs(v, c.currency, c.exchangeRate));

    const rows = contracts
      .map((c) => ({ c, f: financeOf(c, now) }))
      .filter(({ f }) => f.overdueAmount.gt(0) && f.overdueDays >= minDays)
      .map(({ c, f }) => {
        const debt = num(f.overdueUzs);
        if (f.overdueDays <= 30) buckets.d30 += debt;
        else if (f.overdueDays <= 60) buckets.d60 += debt;
        else if (f.overdueDays <= 90) buckets.d90 += debt;
        else buckets.d90p += debt;
        totalUzs += debt;
        byCurrency[c.currency] += num(f.overdueAmount);

        const items = overdueItems(
          { ...c, schedule: c.paymentSchedule },
          now,
          f.paidAmount,
        );
        const next = c.paymentSchedule.find(
          (i) => i.dueDate >= now && i.amount.gt(i.paidAmount),
        );
        const lastPaymentAt = c.payments.reduce<Date | null>(
          (m, p) => (p.amountUzs > 0n && (!m || p.paidAt > m) ? p.paidAt : m),
          null,
        );
        return {
          contractId: c.id,
          number: c.number,
          project: { id: c.projectId, name: names.get(c.projectId) ?? '' },
          customer: c.customer,
          apartment: c.apartment,
          manager: c.manager,
          currency: c.currency,
          exchangeRate: c.exchangeRate,
          totalAmount: c.totalAmount,
          totalUzs: c.totalPriceUzs,
          paidAmount: f.paidAmount,
          paidUzs: f.paidUzs,
          remainingAmount: f.remainingAmount,
          overdueAmount: f.overdueAmount,
          overdueUzs: f.overdueUzs,
          overdueDays: f.overdueDays,
          overdueSince: f.overdueSince,
          lastPaymentAt,
          nextDue: next
            ? {
                dueDate: next.dueDate,
                left: next.amount.sub(next.paidAmount),
              }
            : null,
          overdueItems: items.map((i) => ({
            ...i,
            leftUzs: uzsOf(i.left, c),
          })),
        };
      })
      .sort(
        (a, b) =>
          b.overdueDays - a.overdueDays ||
          num(b.overdueUzs) - num(a.overdueUzs),
      );

    return {
      buckets,
      totalUzs,
      byCurrency: {
        UZS: byCurrency.UZS,
        USD: Math.round(byCurrency.USD * 100) / 100,
      },
      count: rows.length,
      rows,
    };
  }
}
