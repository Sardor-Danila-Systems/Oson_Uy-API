import { randomBytes, randomUUID } from 'crypto';
import { Currency, Prisma, PrismaClient } from '@prisma/client';
import { allocatePayments } from '../contracts/payment-allocation';
import { dec, toUzs } from '../common/money';
import { Plan, PlanApartment } from './plan';

/** Метка всех записей, созданных импортом Uysot. */
export const UYSOT_REF_PREFIX = 'uysot:';

export interface ApplyOptions {
  /** Удалить ранее импортированные из Uysot записи этих проектов и загрузить заново */
  replace: boolean;
  /** Кто запускает импорт — для журнала изменений */
  developerId: number | null;
  /**
   * Пробный импорт: новые квартиры скрыты с сайта, а уже показанные на сайте
   * квартиры не меняются (договоры к ним всё равно привязываются).
   */
  hidden?: boolean;
}

export interface ApplyResult {
  projectIds: number[];
  deleted: {
    bookings: number;
    payments: number;
    contracts: number;
    customers: number;
  };
  apartments: { created: number; updated: number; keptPublic: number };
  customers: number;
  contracts: number;
  payments: number;
  scheduleItems: number;
  bookings: number;
}

const accessCode = () => randomBytes(6).toString('hex').toUpperCase();
const d = (v: number | null) => (v === null ? null : dec(v));

/** Номер квартиры → порядок сортировки внутри этажа. */
const numberOrder = (n: string) => {
  const m = /\d+/.exec(n);
  return m ? Number(m[0]) % 100 : 0;
};

/** Префикс номеров договоров ЖК: самый частый «AVE» из «AVE-13». */
export function commonPrefix(numbers: string[]): string | null {
  const counts = new Map<string, number>();
  for (const n of numbers) {
    const m = /^([A-Za-zА-Яа-я]{2,})-/.exec(n);
    if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  let best: string | null = null;
  for (const [p, c] of counts) if (!best || c > counts.get(best)) best = p;
  return best;
}

/**
 * Запись плана в базу одной транзакцией: либо всё, либо ничего.
 * Квартиры не удаляются: существующие обновляются (статус, цена, ремонт),
 * недостающие создаются. Клиенты, договоры, платежи и брони создаются заново
 * с пометкой externalRef = "uysot:…".
 */
export async function applyPlan(
  prisma: PrismaClient,
  plan: Plan,
  opts: ApplyOptions,
): Promise<ApplyResult> {
  const projectIds = [
    ...new Set([
      ...plan.apartments.map((a) => a.projectId),
      ...plan.customers.map((c) => c.projectId),
    ]),
  ].sort((a, b) => a - b);

  const found = await prisma.project.findMany({
    where: { id: { in: projectIds } },
    select: { id: true },
  });
  const missing = projectIds.filter((id) => !found.some((p) => p.id === id));
  if (missing.length) {
    throw new Error(`Проекты не найдены: ${missing.join(', ')}`);
  }

  return prisma.$transaction(
    async (tx) => {
      const imported = { startsWith: UYSOT_REF_PREFIX };
      const already = await tx.contract.count({
        where: { projectId: { in: projectIds }, externalRef: imported },
      });
      const alreadyCustomers = await tx.customer.count({
        where: { projectId: { in: projectIds }, externalRef: imported },
      });
      if ((already || alreadyCustomers) && !opts.replace) {
        throw new Error(
          `В проектах ${projectIds.join(', ')} уже есть данные из Uysot (договоров: ${already}, клиентов: ${alreadyCustomers}). ` +
            'Запустите с --replace, чтобы удалить их и загрузить заново.',
        );
      }

      const deleted = { bookings: 0, payments: 0, contracts: 0, customers: 0 };
      if (opts.replace) {
        deleted.bookings = (
          await tx.booking.deleteMany({
            where: { projectId: { in: projectIds }, externalRef: imported },
          })
        ).count;
        deleted.payments = (
          await tx.customerPayment.deleteMany({
            where: {
              externalRef: imported,
              customer: { projectId: { in: projectIds } },
            },
          })
        ).count;
        deleted.contracts = (
          await tx.contract.deleteMany({
            where: { projectId: { in: projectIds }, externalRef: imported },
          })
        ).count;
        deleted.customers = (
          await tx.customer.deleteMany({
            where: { projectId: { in: projectIds }, externalRef: imported },
          })
        ).count;
      }

      // ── Квартиры
      const existing = await tx.apartmentUnit.findMany({
        where: { projectId: { in: projectIds } },
        select: {
          id: true,
          projectId: true,
          sectionKey: true,
          number: true,
          crmMetadata: true,
          hiddenFromCatalog: true,
        },
      });
      const aptId = new Map<string, number>();
      const byLocation = new Map(
        existing.map((a) => [`${a.projectId}|${a.sectionKey}|${a.number}`, a]),
      );
      const toCreate: PlanApartment[] = [];
      let updated = 0;
      let keptPublic = 0;
      for (const a of plan.apartments) {
        const ex = byLocation.get(`${a.projectId}|${a.sectionKey}|${a.number}`);
        if (!ex) {
          toCreate.push(a);
          continue;
        }
        aptId.set(a.key, ex.id);
        if (opts.hidden && !ex.hiddenFromCatalog) {
          keptPublic++;
          continue;
        }
        const meta =
          ex.crmMetadata &&
          typeof ex.crmMetadata === 'object' &&
          !Array.isArray(ex.crmMetadata)
            ? (ex.crmMetadata as Record<string, unknown>)
            : {};
        await tx.apartmentUnit.update({
          where: { id: ex.id },
          data: {
            status: a.status,
            renovationState: a.renovationState,
            ...(a.priceUzs !== null
              ? { priceUzs: a.priceUzs, pricePerM2Uzs: a.pricePerM2Uzs }
              : {}),
            crmMetadata: { ...meta, ...a.crmMetadata } as Prisma.InputJsonValue,
          },
        });
        updated++;
      }
      if (toCreate.length) {
        const created = await tx.apartmentUnit.createManyAndReturn({
          data: toCreate.map((a) => ({
            projectId: a.projectId,
            sectionKey: a.sectionKey,
            number: a.number,
            floor: a.floor,
            rooms: a.rooms,
            areaSqm: a.areaSqm,
            priceUzs: a.priceUzs,
            pricePerM2Uzs: a.pricePerM2Uzs,
            status: a.status,
            renovationState: a.renovationState,
            crmMetadata: a.crmMetadata as Prisma.InputJsonValue,
            sortOrder: a.floor * 100 + numberOrder(a.number),
            hiddenFromCatalog: !!opts.hidden,
          })),
          select: { id: true, projectId: true, sectionKey: true, number: true },
        });
        const byLoc = new Map(
          created.map((c) => [
            `${c.projectId}|${c.sectionKey}|${c.number}`,
            c.id,
          ]),
        );
        for (const a of toCreate)
          aptId.set(
            a.key,
            byLoc.get(`${a.projectId}|${a.sectionKey}|${a.number}`),
          );
      }

      // ── Клиенты
      const customers = await tx.customer.createManyAndReturn({
        data: plan.customers.map((c) => ({
          projectId: c.projectId,
          apartmentId: c.apartmentKey
            ? (aptId.get(c.apartmentKey) ?? null)
            : null,
          type: c.type,
          name: c.name,
          phone: c.phone,
          extraPhones: c.extraPhones,
          passportSeries: c.passportSeries,
          passportNumber: c.passportNumber,
          pinfl: c.pinfl,
          inn: c.inn,
          birthDate: c.birthDate,
          address: c.address,
          region: c.region,
          accessCode: accessCode(),
          verificationToken: randomUUID(),
          notes: c.notes,
          externalRef: c.ref,
          createdAt: c.createdAt,
        })),
        select: { id: true, externalRef: true },
      });
      const customerId = new Map(customers.map((c) => [c.externalRef, c.id]));

      // ── Договоры
      const uzs = (v: number, cur: Currency, rate: number | null) =>
        cur === 'USD' && !rate ? 0n : toUzs(v, cur, rate);
      const contracts = await tx.contract.createManyAndReturn({
        data: plan.contracts.map((c) => ({
          projectId: c.projectId,
          apartmentId: aptId.get(c.apartmentKey),
          customerId: customerId.get(c.customerRef),
          managerId: c.managerId,
          number: c.number,
          status: c.status,
          paymentMethod: c.paymentMethod,
          currency: c.currency,
          exchangeRate: d(c.exchangeRate),
          totalAmount: dec(c.totalAmount),
          firstPaymentAmount: dec(c.firstPaymentAmount),
          monthlyAmount: d(c.monthlyAmount),
          discountAmount: dec(c.discountAmount),
          pricePerM2: d(c.pricePerM2),
          totalPriceUzs: uzs(c.totalAmount, c.currency, c.exchangeRate),
          discountPercent: c.discountPercent,
          firstPaymentUzs: uzs(
            c.firstPaymentAmount,
            c.currency,
            c.exchangeRate,
          ),
          termMonths: c.termMonths,
          monthlyAmountUzs:
            c.monthlyAmount !== null
              ? uzs(c.monthlyAmount, c.currency, c.exchangeRate)
              : null,
          paymentDay: c.paymentDay,
          contractDate: c.contractDate,
          notes: c.notes,
          externalRef: c.ref,
          createdAt: c.contractDate,
        })),
        select: { id: true, externalRef: true },
      });
      const contractId = new Map(contracts.map((c) => [c.externalRef, c.id]));
      const contractIdByUid = new Map(
        plan.contracts.map((c) => [c.uid, contractId.get(c.ref)]),
      );

      // ── Платежи
      const payments = await tx.customerPayment.createManyAndReturn({
        data: plan.payments.map((p) => ({
          customerId: customerId.get(p.customerRef),
          contractId: p.contractUid
            ? (contractIdByUid.get(p.contractUid) ?? null)
            : null,
          currency: p.currency,
          amount: dec(p.amount),
          exchangeRate: d(p.exchangeRate),
          contractAmount: dec(p.contractAmount),
          amountUzs: BigInt(p.amountUzs),
          paidAt: p.paidAt,
          comment: p.comment,
          type: p.type,
          method: p.method,
          externalRef: p.ref,
          createdAt: p.paidAt,
        })),
        select: {
          id: true,
          contractId: true,
          contractAmount: true,
          paidAt: true,
        },
      });

      // ── Графики с распределением оплат (FIFO), как после обычного пересчёта
      const paysByContract = new Map<number, typeof payments>();
      for (const p of payments) {
        if (p.contractId === null) continue;
        const list = paysByContract.get(p.contractId) ?? [];
        list.push(p);
        paysByContract.set(p.contractId, list);
      }
      const scheduleData: Prisma.PaymentScheduleItemCreateManyInput[] = [];
      for (const c of plan.contracts) {
        if (!c.schedule.length) continue;
        const id = contractId.get(c.ref);
        const items = c.schedule.map((s, i) => ({
          id: i,
          amount: dec(s.amount),
          sortOrder: i,
          dueDate: s.dueDate,
        }));
        const alloc = allocatePayments(
          dec(c.firstPaymentAmount),
          items,
          (paysByContract.get(id) ?? []).map((p) => ({
            id: p.id,
            contractAmount: p.contractAmount,
            paidAt: p.paidAt,
          })),
        );
        const byItem = new Map(alloc.items.map((a) => [a.id, a]));
        c.schedule.forEach((s, i) => {
          const a = byItem.get(i);
          scheduleData.push({
            contractId: id,
            dueDate: s.dueDate,
            amount: dec(s.amount),
            amountUzs: uzs(s.amount, c.currency, c.exchangeRate),
            paidAmount: a.paidAmount,
            isPaid: a.isPaid,
            paidAt: a.paidAt,
            paymentId: a.paymentId,
            sortOrder: i,
          });
        });
      }
      for (let i = 0; i < scheduleData.length; i += 5000) {
        await tx.paymentScheduleItem.createMany({
          data: scheduleData.slice(i, i + 5000),
        });
      }

      // ── Брони
      const bookings = await tx.booking.createMany({
        data: plan.bookings.map((b) => ({
          projectId: b.projectId,
          apartmentId: aptId.get(b.apartmentKey),
          customerId: customerId.get(b.customerRef),
          managerId: b.managerId,
          status: b.status,
          days: b.days,
          expiresAt: b.expiresAt,
          comment: b.comment,
          contractId: b.contractUid
            ? (contractIdByUid.get(b.contractUid) ?? null)
            : null,
          releasedAt: b.releasedAt,
          releaseReason: b.releaseReason,
          externalRef: b.ref,
          createdAt: b.createdAt,
        })),
      });

      // ── Настройки учёта: префикс номеров, валюта и курс — только если не заданы
      for (const projectId of projectIds) {
        const own = plan.contracts.filter((c) => c.projectId === projectId);
        const usd = own.filter((c) => c.currency === 'USD').length;
        const currency: Currency = usd > own.length / 2 ? 'USD' : 'UZS';
        const rate = own.find((c) => c.exchangeRate)?.exchangeRate ?? null;
        const prefix = commonPrefix(own.map((c) => c.uysotNumber));
        const settings = await tx.projectCrmSettings.findUnique({
          where: { projectId },
        });
        if (!settings) {
          await tx.projectCrmSettings.create({
            data: {
              projectId,
              defaultCurrency: currency,
              contractNumberPrefix: prefix,
              usdRate: d(rate),
            },
          });
        } else {
          await tx.projectCrmSettings.update({
            where: { projectId },
            data: {
              ...(settings.contractNumberPrefix
                ? {}
                : { contractNumberPrefix: prefix }),
              ...(settings.usdRate || !rate ? {} : { usdRate: dec(rate) }),
            },
          });
        }
        await tx.auditLog.create({
          data: {
            projectId,
            entity: 'IMPORT',
            entityId: 0,
            action: 'CREATED',
            summary: `Импорт из Uysot: договоров ${own.length}, клиентов ${
              plan.customers.filter((c) => c.projectId === projectId).length
            }, платежей ${plan.payments.filter((p) => p.projectId === projectId).length}`,
            details: {
              source: 'uysot',
              replace: opts.replace,
              deleted,
            } as Prisma.InputJsonValue,
            developerId: opts.developerId,
          },
        });
      }

      return {
        projectIds,
        deleted,
        apartments: { created: toCreate.length, updated, keptPublic },
        customers: customers.length,
        contracts: contracts.length,
        payments: payments.length,
        scheduleItems: scheduleData.length,
        bookings: bookings.count,
      };
    },
    { timeout: 15 * 60_000, maxWait: 60_000 },
  );
}
