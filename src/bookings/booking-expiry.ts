import { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export const DAY_MS = 86_400_000;

/**
 * Вернуть квартиру в продажу (RESERVED → AVAILABLE), если её больше ничто
 * не держит: нет действующей брони и нет договора (кроме отменённых).
 * Квартиры в других статусах (продана, рассрочка…) не трогаем.
 */
export async function freeApartmentIfIdle(
  db: Db,
  apartmentId: number,
): Promise<boolean> {
  const [activeBookings, contracts] = await Promise.all([
    db.booking.count({ where: { apartmentId, status: 'ACTIVE' } }),
    db.contract.count({
      where: { apartmentId, status: { not: 'CANCELED' } },
    }),
  ]);
  if (activeBookings || contracts) return false;
  const r = await db.apartmentUnit.updateMany({
    where: { id: apartmentId, status: 'RESERVED' },
    data: { status: 'AVAILABLE' },
  });
  return r.count > 0;
}

/**
 * Снять брони с истёкшим сроком (во всех проектах или в одном) и вернуть
 * квартиры в продажу. Вызывается по таймеру и перед чтением шахматки и
 * списка броней, поэтому статусы актуальны, даже если сервер «спал».
 */
export async function expireBookings(
  prisma: PrismaClient,
  projectId?: number,
  now: Date = new Date(),
): Promise<number> {
  const due = await prisma.booking.findMany({
    where: {
      status: 'ACTIVE',
      expiresAt: { lte: now },
      ...(projectId ? { projectId } : {}),
    },
    select: {
      id: true,
      projectId: true,
      apartmentId: true,
      apartment: { select: { number: true, sectionKey: true } },
      customer: { select: { name: true } },
    },
  });
  let expired = 0;
  for (const b of due) {
    await prisma.$transaction(async (tx) => {
      const r = await tx.booking.updateMany({
        where: { id: b.id, status: 'ACTIVE' },
        data: {
          status: 'EXPIRED',
          releasedAt: now,
          releaseReason: 'Срок брони истёк',
        },
      });
      if (!r.count) return; // уже сняли параллельно
      expired++;
      const freed = await freeApartmentIfIdle(tx, b.apartmentId);
      const apt = `${b.apartment.sectionKey ? b.apartment.sectionKey + '-' : ''}${b.apartment.number}`;
      await tx.auditLog.create({
        data: {
          projectId: b.projectId,
          entity: 'BOOKING',
          entityId: b.id,
          action: 'EXPIRED',
          summary: `Бронь кв. ${apt} (${b.customer.name}) снята: срок истёк${freed ? ', квартира снова в продаже' : ''}`,
        },
      });
    });
  }
  return expired;
}

/**
 * Квартире вручную поставили другой статус (не «Забронирована») — её брони
 * больше ничего не держат, снимаем их, чтобы не висели в списке.
 */
export async function releaseBookingsOnManualStatus(
  db: Db,
  projectId: number,
  apartmentIds: number[],
  developerId?: number,
): Promise<number> {
  if (!apartmentIds.length) return 0;
  const active = await db.booking.findMany({
    where: { projectId, apartmentId: { in: apartmentIds }, status: 'ACTIVE' },
    select: {
      id: true,
      apartment: { select: { number: true, sectionKey: true } },
      customer: { select: { name: true } },
    },
  });
  if (!active.length) return 0;
  const reason = 'Статус квартиры изменён вручную';
  await db.booking.updateMany({
    where: { id: { in: active.map((b) => b.id) }, status: 'ACTIVE' },
    data: { status: 'RELEASED', releasedAt: new Date(), releaseReason: reason },
  });
  await db.auditLog.createMany({
    data: active.map((b) => ({
      projectId,
      entity: 'BOOKING',
      entityId: b.id,
      action: 'RELEASED',
      summary: `Бронь кв. ${b.apartment.sectionKey ? b.apartment.sectionKey + '-' : ''}${b.apartment.number} (${b.customer.name}) снята: ${reason.toLowerCase()}`,
      developerId: developerId ?? null,
    })),
  });
  return active.length;
}
