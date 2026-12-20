import { PrismaClient } from '@prisma/client';
import { expireBookings, freeApartmentIfIdle } from './booking-expiry';

type Booking = {
  id: number;
  projectId: number;
  apartmentId: number;
  status: string;
  expiresAt: Date;
};

/** Минимальная подделка Prisma: квартиры, брони, договоры и журнал. */
function fakeDb(state: {
  apartments: { id: number; status: string }[];
  bookings: Booking[];
  contracts: { apartmentId: number; status: string }[];
}) {
  const audit: { action: string; summary: string }[] = [];
  const db = {
    booking: {
      count: ({ where }: { where: { apartmentId: number; status: string } }) =>
        Promise.resolve(
          state.bookings.filter(
            (b) =>
              b.apartmentId === where.apartmentId && b.status === where.status,
          ).length,
        ),
      findMany: ({
        where,
      }: {
        where: { expiresAt: { lte: Date }; projectId?: number };
      }) =>
        Promise.resolve(
          state.bookings
            .filter(
              (b) =>
                b.status === 'ACTIVE' &&
                b.expiresAt <= where.expiresAt.lte &&
                (!where.projectId || b.projectId === where.projectId),
            )
            .map((b) => ({
              ...b,
              apartment: { number: String(b.apartmentId), sectionKey: 'A' },
              customer: { name: 'Клиент' },
            })),
        ),
      updateMany: ({
        where,
        data,
      }: {
        where: { id: number; status: string };
        data: { status: string };
      }) => {
        const b = state.bookings.find(
          (x) => x.id === where.id && x.status === where.status,
        );
        if (b) b.status = data.status;
        return Promise.resolve({ count: b ? 1 : 0 });
      },
    },
    contract: {
      count: ({ where }: { where: { apartmentId: number } }) =>
        Promise.resolve(
          state.contracts.filter(
            (c) =>
              c.apartmentId === where.apartmentId && c.status !== 'CANCELED',
          ).length,
        ),
    },
    apartmentUnit: {
      updateMany: ({
        where,
        data,
      }: {
        where: { id: number; status: string };
        data: { status: string };
      }) => {
        const a = state.apartments.find(
          (x) => x.id === where.id && x.status === where.status,
        );
        if (a) a.status = data.status;
        return Promise.resolve({ count: a ? 1 : 0 });
      },
    },
    auditLog: {
      create: ({ data }: { data: { action: string; summary: string } }) => {
        audit.push(data);
        return Promise.resolve(data);
      },
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return { db: db as unknown as PrismaClient, audit };
}

const now = new Date('2027-01-10T12:00:00Z');
const past = new Date('2027-01-10T11:00:00Z');
const future = new Date('2027-01-12T12:00:00Z');

describe('booking expiry', () => {
  it('expires due bookings and frees the apartment', async () => {
    const state = {
      apartments: [
        { id: 1, status: 'RESERVED' },
        { id: 2, status: 'RESERVED' },
      ],
      bookings: [
        {
          id: 10,
          projectId: 1,
          apartmentId: 1,
          status: 'ACTIVE',
          expiresAt: past,
        },
        {
          id: 11,
          projectId: 1,
          apartmentId: 2,
          status: 'ACTIVE',
          expiresAt: future,
        },
      ],
      contracts: [],
    };
    const { db, audit } = fakeDb(state);
    expect(await expireBookings(db, 1, now)).toBe(1);
    expect(state.bookings.map((b) => b.status)).toEqual(['EXPIRED', 'ACTIVE']);
    expect(state.apartments.map((a) => a.status)).toEqual([
      'AVAILABLE',
      'RESERVED',
    ]);
    expect(audit).toHaveLength(1);
    expect(audit[0].action).toBe('EXPIRED');
    expect(audit[0].summary).toContain('снова в продаже');
  });

  it('does not free an apartment that has a contract', async () => {
    const state = {
      apartments: [{ id: 1, status: 'RESERVED' }],
      bookings: [
        {
          id: 10,
          projectId: 1,
          apartmentId: 1,
          status: 'ACTIVE',
          expiresAt: past,
        },
      ],
      contracts: [{ apartmentId: 1, status: 'ACTIVE' }],
    };
    const { db } = fakeDb(state);
    await expireBookings(db, undefined, now);
    expect(state.bookings[0].status).toBe('EXPIRED');
    expect(state.apartments[0].status).toBe('RESERVED');
  });

  it('frees only RESERVED apartments with nothing holding them', async () => {
    const state = {
      apartments: [
        { id: 1, status: 'SOLD' },
        { id: 2, status: 'RESERVED' },
      ],
      bookings: [
        {
          id: 10,
          projectId: 1,
          apartmentId: 2,
          status: 'ACTIVE',
          expiresAt: future,
        },
      ],
      contracts: [],
    };
    const { db } = fakeDb(state);
    expect(await freeApartmentIfIdle(db, 1)).toBe(false);
    expect(await freeApartmentIfIdle(db, 2)).toBe(false);
    state.bookings[0].status = 'RELEASED';
    expect(await freeApartmentIfIdle(db, 2)).toBe(true);
    expect(state.apartments.map((a) => a.status)).toEqual([
      'SOLD',
      'AVAILABLE',
    ]);
  });
});
