import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CrmSettingsService } from '../crm-settings/crm-settings.service';
import { DAY_MS, expireBookings, freeApartmentIfIdle } from './booking-expiry';
import {
  CreateBookingDto,
  ExtendBookingDto,
  ListBookingsQuery,
  ReleaseBookingDto,
} from './dto/booking.dto';

/** Как часто сервер сам снимает просроченные брони. */
const EXPIRY_INTERVAL_MS = 10 * 60 * 1000;

const BOOKING_INCLUDE = {
  apartment: {
    select: {
      id: true,
      number: true,
      sectionKey: true,
      floor: true,
      status: true,
    },
  },
  customer: { select: { id: true, name: true, phone: true } },
  manager: { select: { id: true, name: true } },
  contract: { select: { id: true, number: true } },
} satisfies Prisma.BookingInclude;

function aptLabel(a: { number: string; sectionKey: string | null }) {
  return `${a.sectionKey ? a.sectionKey + '-' : ''}${a.number}`;
}

function fmtDay(d: Date) {
  return d.toLocaleDateString('ru-RU', { timeZone: 'Asia/Tashkent' });
}

@Injectable()
export class BookingsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BookingsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crmSettings: CrmSettingsService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    const tick = () =>
      expireBookings(this.prisma)
        .then((n) => {
          if (n) this.logger.log(`Снято просроченных броней: ${n}`);
        })
        .catch((e: unknown) =>
          this.logger.error('Не удалось снять просроченные брони', e as Error),
        );
    void tick();
    this.timer = setInterval(() => void tick(), EXPIRY_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async list(projectId: number, query: ListBookingsQuery) {
    await expireBookings(this.prisma, projectId);
    const status = query.status ?? 'ACTIVE';
    const where: Prisma.BookingWhereInput = { projectId };
    if (status === 'ACTIVE') where.status = 'ACTIVE';
    if (status === 'HISTORY') where.status = { not: 'ACTIVE' };
    const items = await this.prisma.booking.findMany({
      where,
      include: BOOKING_INCLUDE,
      orderBy:
        status === 'ACTIVE' ? { expiresAt: 'asc' } : { updatedAt: 'desc' },
      take: status === 'ACTIVE' ? undefined : 500,
    });
    return { items };
  }

  async create(projectId: number, developerId: number, dto: CreateBookingDto) {
    await expireBookings(this.prisma, projectId);

    const [apartment, customer, settings] = await Promise.all([
      this.prisma.apartmentUnit.findFirst({
        where: { id: dto.apartmentId, projectId },
        select: { id: true, number: true, sectionKey: true },
      }),
      this.prisma.customer.findFirst({
        where: { id: dto.customerId, projectId },
        select: { id: true, name: true },
      }),
      this.crmSettings.get(projectId),
    ]);
    if (!apartment) throw new NotFoundException('Квартира не найдена');
    if (!customer) throw new NotFoundException('Клиент не найден');

    const days = dto.days ?? settings.bookingDefaultDays;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + days * DAY_MS);

    const booking = await this.prisma.$transaction(async (tx) => {
      // Блокируем строку квартиры, чтобы два менеджера не забронировали её одновременно
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status::text AS status FROM apartments
        WHERE id = ${apartment.id} FOR UPDATE`;
      const existing = await tx.booking.findFirst({
        where: { apartmentId: apartment.id, status: 'ACTIVE' },
        include: { customer: { select: { name: true } } },
      });
      if (existing) {
        throw new ConflictException(
          `Квартира уже забронирована за ${existing.customer.name} до ${fmtDay(existing.expiresAt)}`,
        );
      }
      const contract = await tx.contract.findFirst({
        where: { apartmentId: apartment.id, status: { not: 'CANCELED' } },
        select: { number: true },
      });
      if (contract) {
        throw new ConflictException(
          `На квартиру уже оформлен договор №${contract.number}`,
        );
      }
      if (locked?.status !== 'AVAILABLE' && locked?.status !== 'RESERVED') {
        throw new BadRequestException(
          'Забронировать можно только свободную квартиру',
        );
      }

      const created = await tx.booking.create({
        data: {
          projectId,
          apartmentId: apartment.id,
          customerId: customer.id,
          managerId: developerId,
          days,
          expiresAt,
          comment: dto.comment?.trim() || null,
        },
        include: BOOKING_INCLUDE,
      });
      await tx.apartmentUnit.update({
        where: { id: apartment.id },
        data: { status: 'RESERVED' },
      });
      await tx.auditLog.create({
        data: {
          projectId,
          entity: 'BOOKING',
          entityId: created.id,
          action: 'CREATED',
          summary: `Бронь кв. ${aptLabel(apartment)} за ${customer.name} на ${days} дн. (до ${fmtDay(expiresAt)})`,
          developerId,
        },
      });
      return created;
    });
    return booking;
  }

  async extend(
    projectId: number,
    bookingId: number,
    developerId: number,
    dto: ExtendBookingDto,
  ) {
    await expireBookings(this.prisma, projectId);
    const b = await this.findActive(projectId, bookingId);
    const base = Math.max(b.expiresAt.getTime(), Date.now());
    const expiresAt = new Date(base + dto.days * DAY_MS);
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.booking.updateMany({
        where: { id: b.id, status: 'ACTIVE' },
        data: { expiresAt, days: b.days + dto.days },
      });
      if (!r.count) throw new ConflictException('Бронь уже снята');
      await tx.auditLog.create({
        data: {
          projectId,
          entity: 'BOOKING',
          entityId: b.id,
          action: 'EXTENDED',
          summary: `Бронь кв. ${aptLabel(b.apartment)} (${b.customer.name}) продлена на ${dto.days} дн., до ${fmtDay(expiresAt)}`,
          developerId,
        },
      });
      return tx.booking.findUniqueOrThrow({
        where: { id: b.id },
        include: BOOKING_INCLUDE,
      });
    });
  }

  async release(
    projectId: number,
    bookingId: number,
    developerId: number,
    dto: ReleaseBookingDto,
  ) {
    await expireBookings(this.prisma, projectId);
    const b = await this.findActive(projectId, bookingId);
    const reason = dto.reason?.trim() || 'Снята вручную';
    return this.prisma.$transaction(async (tx) => {
      const r = await tx.booking.updateMany({
        where: { id: b.id, status: 'ACTIVE' },
        data: {
          status: 'RELEASED',
          releasedAt: new Date(),
          releaseReason: reason,
        },
      });
      if (!r.count) throw new ConflictException('Бронь уже снята');
      const freed = await freeApartmentIfIdle(tx, b.apartmentId);
      await tx.auditLog.create({
        data: {
          projectId,
          entity: 'BOOKING',
          entityId: b.id,
          action: 'RELEASED',
          summary: `Бронь кв. ${aptLabel(b.apartment)} (${b.customer.name}) снята: ${reason}${freed ? ', квартира снова в продаже' : ''}`,
          developerId,
        },
      });
      return tx.booking.findUniqueOrThrow({
        where: { id: b.id },
        include: BOOKING_INCLUDE,
      });
    });
  }

  private async findActive(projectId: number, bookingId: number) {
    const b = await this.prisma.booking.findFirst({
      where: { id: bookingId, projectId },
      include: BOOKING_INCLUDE,
    });
    if (!b) throw new NotFoundException('Бронь не найдена');
    if (b.status !== 'ACTIVE') {
      throw new ConflictException(
        b.status === 'EXPIRED'
          ? 'Срок брони уже истёк, квартира снята с брони'
          : 'Бронь уже не действует',
      );
    }
    return b;
  }
}
