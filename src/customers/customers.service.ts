import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../prisma.service';
import { normalizePhone } from '../common/utils/phone';
import { ApartmentsService } from '../apartments/apartments.service';
import { APARTMENT_UNIT_LAYOUT_INCLUDE } from '../apartments/apartment-unit.include';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { FilterCustomerDto } from './dto/filter-customer.dto';
import { CreateCustomerPaymentDto } from './dto/create-customer-payment.dto';
import { UpdateCustomerPaymentDto } from './dto/update-customer-payment.dto';
import { CreateCustomerDocumentDto } from './dto/create-customer-document.dto';
import { CustomerProfileDto } from './dto/customer-profile.dto';
import { BalanceTopUpDto } from './dto/balance-top-up.dto';
import { customerBalance, customerBalances } from './customer-balance';
import { dec, toUzs } from '../common/money';
import { financeOf, FINANCE_SELECT } from '../contracts/contract-finance';
import { CrmSettingsService } from '../crm-settings/crm-settings.service';
import { ExchangeRateService } from '../crm-settings/exchange-rate.service';

/** Пустая строка → null, чтобы поля очищались, а не хранили пробелы. */
const text = (v: string | null | undefined) =>
  v === undefined ? undefined : v === null ? null : v.trim() || null;
const day = (v: string | null | undefined) =>
  v === undefined ? undefined : v === null || v === '' ? null : new Date(v);

/**
 * Поля карточки покупателя из DTO → данные Prisma. Ключи, которых нет в DTO,
 * не попадают в результат, поэтому подходит и для создания, и для частичного обновления.
 */
export function customerProfileData(
  dto: CustomerProfileDto,
): Prisma.CustomerUncheckedUpdateInput {
  const data: Prisma.CustomerUncheckedUpdateInput = {};
  if (dto.type !== undefined) data.type = dto.type;
  if (dto.extraPhones !== undefined) {
    data.extraPhones = Array.from(
      new Set(dto.extraPhones.map(normalizePhone).filter((p) => p.length >= 5)),
    );
  }
  const textKeys = [
    'passportSeries',
    'passportNumber',
    'passportIssuedBy',
    'pinfl',
    'address',
    'city',
    'region',
    'email',
    'inn',
    'directorName',
    'bankName',
    'bankMfo',
    'bankAccount',
  ] as const;
  for (const k of textKeys) {
    const v = text(dto[k]);
    if (v !== undefined)
      data[k] = k === 'passportSeries' && v ? v.toUpperCase() : v;
  }
  const dateKeys = [
    'passportIssuedAt',
    'passportExpiresAt',
    'birthDate',
  ] as const;
  for (const k of dateKeys) {
    const v = day(dto[k]);
    if (v !== undefined) data[k] = v;
  }
  return data;
}

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly apartmentsService: ApartmentsService,
    private readonly crmSettings: CrmSettingsService,
    private readonly rates: ExchangeRateService,
  ) {}

  private async newAccessCode(): Promise<string> {
    for (let i = 0; i < 10; i++) {
      const code = randomBytes(6).toString('hex').toUpperCase();
      const taken = await this.prisma.customer.findUnique({
        where: { accessCode: code },
        select: { id: true },
      });
      if (!taken) return code;
    }
    throw new BadRequestException('Could not allocate access code');
  }

  /** Поиск по цифрам: телефоны (включая дополнительные), ПИНФЛ, паспорт, ИНН. */
  private digitSearch(search: string): Prisma.CustomerWhereInput[] {
    const digits = search.replace(/\D/g, '');
    if (digits.length < 3) return [];
    const fullPhones = [digits];
    if (digits.length === 9) fullPhones.push(`998${digits}`);
    return [
      { phone: { contains: digits } },
      { extraPhones: { hasSome: fullPhones } },
      { pinfl: { contains: digits } },
      { passportNumber: { contains: digits } },
      { inn: { contains: digits } },
    ];
  }

  async list(projectId: number, developerId: number, query: FilterCustomerDto) {
    await this.apartmentsService.assertProjectMember(projectId, developerId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;
    const search = query.search?.trim();

    const where: Prisma.CustomerWhereInput = {
      projectId,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              ...this.digitSearch(search),
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        include: {
          apartment: {
            select: {
              id: true,
              number: true,
              floor: true,
              sectionKey: true,
              rooms: true,
              areaSqm: true,
              status: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.customer.count({ where }),
    ]);

    // Attach contract finance (paid / remaining / overdue debt) per customer
    const customerIds = items.map((c) => c.id);
    const contracts = customerIds.length
      ? await this.prisma.contract.findMany({
          where: {
            projectId,
            customerId: { in: customerIds },
            status: { not: 'CANCELED' },
          },
          orderBy: { contractDate: 'desc' },
          select: {
            ...FINANCE_SELECT,
            id: true,
            number: true,
            customerId: true,
            totalPriceUzs: true,
          },
        })
      : [];

    const now = new Date();
    const financeByCustomer = new Map<
      number,
      {
        contractId: number;
        contractNumber: string;
        status: string;
        totalPriceUzs: bigint;
        paidUzs: bigint;
        remainingUzs: bigint;
        debtUzs: bigint;
        overdueDays: number;
        currency: string;
      }
    >();
    for (const c of contracts) {
      if (financeByCustomer.has(c.customerId)) continue; // latest only
      const f = financeOf(c, now);
      financeByCustomer.set(c.customerId, {
        contractId: c.id,
        contractNumber: c.number,
        status: c.status,
        totalPriceUzs: c.totalPriceUzs,
        paidUzs: f.paidUzs,
        remainingUzs: f.remainingUzs,
        debtUzs: f.overdueUzs,
        overdueDays: f.overdueDays,
        currency: c.currency,
      });
    }

    const balances = await customerBalances(this.prisma, customerIds);
    const enriched = items.map((c) => {
      const b = balances.get(c.id);
      return {
        ...c,
        finance: financeByCustomer.get(c.id) ?? null,
        // Баланс клиента (аванс/переплата) — только если не нулевой
        balance: b && (!b.UZS.isZero() || !b.USD.isZero()) ? b : null,
      };
    });

    return { items: enriched, total, page, limit };
  }

  async create(projectId: number, dto: CreateCustomerDto, developerId: number) {
    await this.apartmentsService.assertProjectMember(projectId, developerId);
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('Invalid phone');

    let apartmentId: number | null = dto.apartmentId ?? null;
    if (apartmentId != null) {
      const apt = await this.prisma.apartmentUnit.findFirst({
        where: { id: apartmentId, projectId },
      });
      if (!apt) throw new BadRequestException('Apartment not in this project');
    }

    const accessCode = await this.newAccessCode();
    const verificationToken = randomUUID();

    const customer = await this.prisma.customer.create({
      data: {
        projectId,
        apartmentId,
        name: dto.name.trim(),
        phone,
        accessCode,
        verificationToken,
        totalPriceUzs: dto.totalPriceUzs ?? null,
        monthlyDueUzs: dto.monthlyDueUzs ?? null,
        notes: dto.notes?.trim() || null,
        ...(customerProfileData(dto) as Prisma.CustomerUncheckedCreateInput),
      },
      include: { apartment: true },
    });

    if (apartmentId != null) {
      await this.prisma.apartmentUnit.update({
        where: { id: apartmentId },
        data: { status: 'RESERVED' },
      });
    }

    return customer;
  }

  async findOne(projectId: number, customerId: number, developerId: number) {
    await this.apartmentsService.assertProjectMember(projectId, developerId);
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, projectId },
      include: {
        apartment: true,
        payments: { orderBy: { paidAt: 'desc' } },
        documents: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!c) throw new NotFoundException('Customer not found');
    return c;
  }

  async update(
    projectId: number,
    customerId: number,
    dto: UpdateCustomerDto,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    let apartmentId = dto.apartmentId;
    if (apartmentId !== undefined && apartmentId !== null) {
      const apt = await this.prisma.apartmentUnit.findFirst({
        where: { id: apartmentId, projectId },
      });
      if (!apt) throw new BadRequestException('Apartment not in this project');
    }

    const prev = await this.prisma.customer.findFirst({
      where: { id: customerId, projectId },
    });
    if (!prev) throw new NotFoundException('Customer not found');

    const updated = await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        ...(dto.name != null ? { name: dto.name.trim() } : {}),
        ...(dto.phone != null ? { phone: normalizePhone(dto.phone) } : {}),
        ...(dto.apartmentId !== undefined ? { apartmentId } : {}),
        ...(dto.totalPriceUzs !== undefined
          ? { totalPriceUzs: dto.totalPriceUzs }
          : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.monthlyDueUzs !== undefined
          ? { monthlyDueUzs: dto.monthlyDueUzs }
          : {}),
        ...customerProfileData(dto),
      },
      include: { apartment: true, payments: true, documents: true },
    });

    if (dto.apartmentId !== undefined && dto.apartmentId !== prev.apartmentId) {
      if (prev.apartmentId != null) {
        await this.prisma.apartmentUnit.update({
          where: { id: prev.apartmentId },
          data: { status: 'AVAILABLE' },
        });
      }
      if (dto.apartmentId != null) {
        await this.prisma.apartmentUnit.update({
          where: { id: dto.apartmentId },
          data: { status: 'RESERVED' },
        });
      }
    }

    return updated;
  }

  async regenerateAccessCode(
    projectId: number,
    customerId: number,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    const accessCode = await this.newAccessCode();
    return this.prisma.customer.update({
      where: { id: customerId },
      data: { accessCode },
      select: { id: true, accessCode: true },
    });
  }

  async addPayment(
    projectId: number,
    customerId: number,
    dto: CreateCustomerPaymentDto,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    if (dto.type === 'BALANCE') {
      throw new BadRequestException('Аванс на баланс вносится через /balance');
    }
    return this.prisma.customerPayment.create({
      data: {
        customerId,
        currency: 'UZS',
        amount: dec(dto.amountUzs),
        contractAmount: dec(0),
        amountUzs: dto.amountUzs,
        paidAt: new Date(dto.paidAt),
        comment: dto.comment?.trim() || null,
        type: dto.type ?? 'OTHER',
      },
    });
  }

  // ── Баланс клиента (UZS и USD) ───────────────────────────────────────────

  /** Баланс по валютам и история движений. */
  async getBalance(projectId: number, customerId: number, developerId: number) {
    await this.findOne(projectId, customerId, developerId);
    const [balance, entries] = await Promise.all([
      customerBalance(this.prisma, customerId),
      this.prisma.customerPayment.findMany({
        where: {
          customerId,
          OR: [{ type: 'BALANCE' }, { method: 'BALANCE' }],
        },
        orderBy: [{ paidAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          type: true,
          method: true,
          currency: true,
          amount: true,
          amountUzs: true,
          exchangeRate: true,
          paidAt: true,
          comment: true,
          balanceSourceId: true,
          contract: { select: { id: true, number: true } },
        },
      }),
    ]);
    return {
      balance,
      // Для истории: приход на баланс — плюс, списание — минус
      entries: entries.map((e) => ({
        ...e,
        delta: e.type === 'BALANCE' ? e.amount : e.amount.neg(),
      })),
    };
  }

  /** Принять аванс на баланс клиента (без договора). */
  async topUpBalance(
    projectId: number,
    customerId: number,
    dto: BalanceTopUpDto,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    const paidAt = new Date(dto.paidAt);
    let rate: Prisma.Decimal | null = null;
    if (dto.currency === 'USD') {
      if (dto.exchangeRate !== undefined) rate = dec(dto.exchangeRate);
      else {
        const settings = await this.crmSettings.get(projectId);
        rate =
          settings.usdRate ??
          (await this.rates
            .usd(paidAt.toISOString().slice(0, 10))
            .then((r) => (r ? dec(r.rate) : null)));
      }
      if (!rate) throw new BadRequestException('Укажите курс (сумов за 1 USD)');
    }
    const amount = dec(dto.amount).toDecimalPlaces(
      dto.currency === 'UZS' ? 0 : 2,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    await this.prisma.customerPayment.create({
      data: {
        customerId,
        contractId: null,
        currency: dto.currency,
        amount,
        exchangeRate: rate,
        contractAmount: dec(0),
        amountUzs: toUzs(amount, dto.currency, rate),
        paidAt,
        type: 'BALANCE',
        method: dto.method,
        comment: dto.comment?.trim() || 'Аванс на баланс',
      },
    });
    return this.getBalance(projectId, customerId, developerId);
  }

  async updatePayment(
    projectId: number,
    customerId: number,
    paymentId: number,
    dto: UpdateCustomerPaymentDto,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    const pay = await this.prisma.customerPayment.findFirst({
      where: { id: paymentId, customerId },
    });
    if (!pay) throw new NotFoundException('Payment not found');
    this.assertLegacyPayment(pay);
    if (dto.amountUzs != null && pay.type === 'BALANCE') {
      const balance = await customerBalance(this.prisma, customerId);
      const after = balance[pay.currency].sub(pay.amount).add(dto.amountUzs);
      if (pay.currency !== 'UZS' || after.lt(0)) {
        throw new BadRequestException(
          'Аванс уже частично потрачен или внесён в USD — удалите его и внесите заново',
        );
      }
    }
    if (dto.type === 'BALANCE' && pay.type !== 'BALANCE') {
      throw new BadRequestException('Аванс на баланс вносится через /balance');
    }
    return this.prisma.customerPayment.update({
      where: { id: paymentId },
      data: {
        ...(dto.amountUzs != null
          ? { amountUzs: dto.amountUzs, amount: dec(dto.amountUzs) }
          : {}),
        ...(dto.paidAt != null ? { paidAt: new Date(dto.paidAt) } : {}),
        ...(dto.comment !== undefined ? { comment: dto.comment } : {}),
        ...(dto.type != null ? { type: dto.type } : {}),
      },
    });
  }

  async removePayment(
    projectId: number,
    customerId: number,
    paymentId: number,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    const pay = await this.prisma.customerPayment.findFirst({
      where: { id: paymentId, customerId },
    });
    if (!pay) throw new NotFoundException('Payment not found');
    this.assertLegacyPayment(pay);
    if (pay.type === 'BALANCE') {
      const balance = await customerBalance(this.prisma, customerId);
      if (balance[pay.currency].lt(pay.amount)) {
        throw new BadRequestException(
          'Этот аванс уже потрачен на оплату договора — сначала удалите списание с баланса',
        );
      }
    }
    await this.prisma.customerPayment.delete({ where: { id: paymentId } });
    return { ok: true };
  }

  /**
   * Платежи по договору и переплаты меняются только через договор, иначе
   * разъедется распределение по графику и баланс клиента.
   */
  private assertLegacyPayment(pay: {
    contractId: number | null;
    balanceSourceId: number | null;
  }) {
    if (pay.contractId !== null) {
      throw new BadRequestException(
        'Это платёж по договору — измените или удалите его на странице договора',
      );
    }
    if (pay.balanceSourceId !== null) {
      throw new BadRequestException(
        'Это переплата по платежу договора — удалите исходный платёж на странице договора',
      );
    }
  }

  async addDocument(
    projectId: number,
    customerId: number,
    dto: CreateCustomerDocumentDto,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    return this.prisma.customerDocument.create({
      data: {
        customerId,
        title: dto.title.trim(),
        fileUrl: dto.fileUrl.trim(),
        mimeType: dto.mimeType?.trim() || null,
        isContract: dto.isContract ?? false,
      },
    });
  }

  async removeDocument(
    projectId: number,
    customerId: number,
    documentId: number,
    developerId: number,
  ) {
    await this.findOne(projectId, customerId, developerId);
    const doc = await this.prisma.customerDocument.findFirst({
      where: { id: documentId, customerId },
    });
    if (!doc) throw new NotFoundException('Document not found');
    await this.prisma.customerDocument.delete({ where: { id: documentId } });
    return { ok: true };
  }

  /** Buyer cabinet — full snapshot */
  async getCabinetSnapshot(customerId: number) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      include: {
        project: {
          include: { developer: { select: { id: true, name: true } } },
        },
        apartment: { include: APARTMENT_UNIT_LAYOUT_INCLUDE },
        payments: { orderBy: { paidAt: 'desc' } },
        documents: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const milestones = await this.prisma.projectProgressMilestone.findMany({
      where: { projectId: customer.projectId },
      orderBy: { sortOrder: 'asc' },
    });

    const total = Number(
      customer.totalPriceUzs ?? customer.apartment?.priceUzs ?? 0,
    );
    // Оплата с баланса — не новые деньги: они уже учтены, когда пришли на баланс
    const paid = customer.payments
      .filter((p) => p.method !== 'BALANCE')
      .reduce((s, p) => s + Number(p.amountUzs), 0);
    const remaining = Math.max(0, total - paid);

    return {
      customer: {
        id: customer.id,
        name: customer.name,
        phone: customer.phone,
        verificationToken: customer.verificationToken,
      },
      project: {
        id: customer.project.id,
        name: customer.project.name,
        location: customer.project.location,
        developerName: customer.project.developer?.name,
      },
      apartment: customer.apartment
        ? this.apartmentsService.serializeUnit(customer.apartment)
        : null,
      finances: {
        totalPriceUzs: total,
        paidUzs: paid,
        remainingUzs: remaining,
        debtUzs: remaining,
        monthlyDueUzs: customer.monthlyDueUzs,
      },
      payments: customer.payments,
      documents: customer.documents,
      progress: {
        milestones: milestones.map((m) => ({
          id: m.id,
          title: m.title,
          done: m.done,
          sortOrder: m.sortOrder,
          photoUrls: (m as { photoUrls?: string[] }).photoUrls ?? [],
        })),
      },
    };
  }
}
