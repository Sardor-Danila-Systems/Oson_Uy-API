import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ApartmentStatus,
  ContractStatus,
  Currency,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CrmSettingsService } from '../crm-settings/crm-settings.service';
import { dec, fromUzs, round2, splitEven, toUzs } from '../common/money';
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { FilterContractDto } from './dto/filter-contract.dto';
import { AddPaymentDto } from './dto/add-payment.dto';

const CONTRACT_INCLUDE = {
  apartment: {
    select: {
      id: true,
      number: true,
      floor: true,
      sectionKey: true,
      rooms: true,
      areaSqm: true,
      priceUzs: true,
      pricePerM2Uzs: true,
      renovationState: true,
      apartmentClass: true,
      layoutImageUrl: true,
      status: true,
      project: { select: { id: true, name: true } },
    },
  },
  customer: {
    select: {
      id: true,
      name: true,
      phone: true,
      passportSeries: true,
      passportNumber: true,
      passportIssuedBy: true,
      passportIssuedAt: true,
      passportExpiresAt: true,
      pinfl: true,
      birthDate: true,
      address: true,
      city: true,
      region: true,
      email: true,
      type: true,
      extraPhones: true,
      inn: true,
      directorName: true,
      bankName: true,
      bankMfo: true,
      bankAccount: true,
    },
  },
  manager: { select: { id: true, name: true, phone: true } },
  broker: { select: { id: true, name: true, phone: true } },
  payments: {
    orderBy: { paidAt: 'desc' as const },
    select: {
      id: true,
      amountUzs: true,
      paidAt: true,
      type: true,
      method: true,
      comment: true,
      receiptUrl: true,
      createdAt: true,
    },
  },
  paymentSchedule: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      id: true,
      dueDate: true,
      amount: true,
      amountUzs: true,
      isPaid: true,
      paidAt: true,
      sortOrder: true,
    },
  },
} satisfies Prisma.ContractInclude;

@Injectable()
export class ContractsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crmSettings: CrmSettingsService,
  ) {}

  // ── Helpers ──────────────────────────────────────────────────────────────

  private async assertMember(projectId: number, developerId: number) {
    const member = await this.prisma.projectMember.findUnique({
      where: { projectId_developerId: { projectId, developerId } },
    });
    if (!member) throw new ForbiddenException('Access denied');
  }

  /** Журнал изменений — «кто, что и когда поменял» (виден в разделе Финансы). */
  private async audit(
    projectId: number,
    entity: string,
    entityId: number,
    action: string,
    summary: string,
    developerId?: number,
    details?: unknown,
  ) {
    try {
      await this.prisma.auditLog.create({
        data: {
          projectId,
          entity,
          entityId,
          action,
          summary,
          developerId: developerId ?? null,
          details:
            details === undefined
              ? undefined
              : (details as Prisma.InputJsonValue),
        },
      });
    } catch {
      /* журнал не должен ломать основную операцию */
    }
  }

  /** Clamp a day-of-month to a valid value for the given year/month. */
  private dueDateFor(
    contractDate: Date,
    monthsAhead: number,
    paymentDay: number,
  ): Date {
    const year = contractDate.getFullYear();
    const month = contractDate.getMonth() + monthsAhead;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    return new Date(year, month, Math.min(paymentDay, daysInMonth));
  }

  /**
   * График рассрочки после первоначального взноса — в валюте договора.
   * Для UZS части целые (сумы), для USD — до центов; остаток уходит в последний месяц.
   */
  private generateSchedule(
    contractId: number,
    total: Prisma.Decimal,
    firstPayment: Prisma.Decimal,
    termMonths: number,
    contractDate: Date,
    paymentDay: number,
    currency: Currency,
    rate: Prisma.Decimal | null,
  ) {
    const remaining = total.sub(firstPayment);
    if (remaining.lte(0) || termMonths <= 1) return [];

    const parts = splitEven(remaining, termMonths, currency === 'UZS' ? 0 : 2);
    return parts.map((amount, i) => ({
      contractId,
      dueDate: this.dueDateFor(contractDate, i + 1, paymentDay),
      amount,
      amountUzs: toUzs(amount, currency, rate),
      sortOrder: i + 1,
    }));
  }

  // ── CRUD ──────────────────────────────────────────────────────────────────

  async list(projectId: number, developerId: number, query: FilterContractDto) {
    await this.assertMember(projectId, developerId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;
    const search = query.search?.trim();

    const where: Prisma.ContractWhereInput = {
      projectId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.paymentMethod ? { paymentMethod: query.paymentMethod } : {}),
      ...(query.managerId ? { managerId: query.managerId } : {}),
      ...(search
        ? {
            OR: [
              { number: { contains: search, mode: 'insensitive' } },
              { customer: { name: { contains: search, mode: 'insensitive' } } },
              {
                customer: {
                  phone: { contains: search.replace(/\D/g, '') },
                },
              },
              {
                apartment: {
                  number: { contains: search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.contract.findMany({
        where,
        skip,
        take: limit,
        orderBy: { contractDate: 'desc' },
        include: CONTRACT_INCLUDE,
      }),
      this.prisma.contract.count({ where }),
    ]);

    // Compute paid totals + просроченную задолженность per contract
    const now = new Date();
    const enriched = items.map((c) => {
      const paidUzs = c.payments.reduce((s, p) => s + p.amountUzs, 0n);
      const remainingUzs = c.totalPriceUzs - paidUzs;
      const overdueUzs =
        c.status === 'CANCELED' || c.status === 'COMPLETED'
          ? 0n
          : c.paymentSchedule
              .filter((s) => !s.isPaid && s.dueDate < now)
              .reduce((s, i) => s + i.amountUzs, 0n);
      return { ...c, paidUzs, remainingUzs, overdueUzs };
    });

    return { items: enriched, total, page, limit };
  }

  async findOne(projectId: number, contractId: number, developerId: number) {
    await this.assertMember(projectId, developerId);

    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
      include: CONTRACT_INCLUDE,
    });
    if (!contract) throw new NotFoundException('Contract not found');

    const paidUzs = contract.payments.reduce((s, p) => s + p.amountUzs, 0n);
    const remainingUzs = contract.totalPriceUzs - paidUzs;

    // Current month debt
    const now = new Date();
    const overdueItems = contract.paymentSchedule.filter(
      (s) => !s.isPaid && new Date(s.dueDate) < now,
    );
    const debtUzs = overdueItems.reduce((s, i) => s + i.amountUzs, 0n);

    return { ...contract, paidUzs, remainingUzs, debtUzs };
  }

  async create(projectId: number, developerId: number, dto: CreateContractDto) {
    await this.assertMember(projectId, developerId);

    // Verify apartment belongs to project
    const apartment = await this.prisma.apartmentUnit.findFirst({
      where: { id: dto.apartmentId, projectId },
    });
    if (!apartment) throw new NotFoundException('Apartment not found');

    // Verify customer belongs to project
    const customer = await this.prisma.customer.findFirst({
      where: { id: dto.customerId, projectId },
    });
    if (!customer) throw new NotFoundException('Customer not found');

    const settings = await this.crmSettings.get(projectId);
    const currency: Currency = dto.currency ?? settings.defaultCurrency;
    const rate =
      currency === 'USD'
        ? dto.exchangeRate !== undefined
          ? dec(dto.exchangeRate)
          : settings.usdRate
        : null;
    if (currency === 'USD' && (!rate || rate.lte(0))) {
      throw new BadRequestException(
        'Для договора в USD укажите курс (сумов за 1 USD)',
      );
    }
    const places = currency === 'UZS' ? 0 : 2;
    const money = (v: number | undefined) =>
      v === undefined
        ? undefined
        : dec(v).toDecimalPlaces(places, Prisma.Decimal.ROUND_HALF_UP);

    // Суммы в валюте договора; старые поля *Uzs принимаются только для договоров в сумах
    const total =
      money(dto.totalAmount) ??
      (currency === 'UZS' ? money(dto.totalPriceUzs) : undefined);
    if (total === undefined) {
      throw new BadRequestException('Укажите сумму договора (totalAmount)');
    }
    let firstPayment =
      money(dto.firstPaymentAmount) ??
      (currency === 'UZS' ? money(dto.firstPaymentUzs) : undefined) ??
      dec(0);

    const contractDate = dto.contractDate
      ? new Date(dto.contractDate)
      : new Date();
    // Day of month for installments — defaults to the contract date's day
    const paymentDay = dto.paymentDay ?? contractDate.getDate();
    const discountPercent = dto.discountPercent ?? 0;
    const termMonths = dto.termMonths;

    // For full / cash payments without an explicit first payment, the whole
    // sum is paid up-front. Otherwise the first payment is the down payment.
    const isFullUpfront =
      dto.paymentMethod === 'FULL' || dto.paymentMethod === 'CASH';
    if (isFullUpfront && firstPayment.lte(0)) firstPayment = total;
    if (firstPayment.gt(total)) firstPayment = total;

    // The contract is fully covered by the up-front payment
    const fullyPaidUpfront = total.gt(0) && firstPayment.gte(total);

    const monthlyAmount =
      termMonths > 1
        ? total
            .sub(firstPayment)
            .div(termMonths)
            .toDecimalPlaces(places, Prisma.Decimal.ROUND_DOWN)
        : null;
    const totalPriceUzs = toUzs(total, currency, rate);
    const firstPaymentUzs = toUzs(firstPayment, currency, rate);

    // Determine apartment status from payment method
    const aptStatus: ApartmentStatus = fullyPaidUpfront
      ? ApartmentStatus.SOLD
      : dto.paymentMethod === 'MORTGAGE'
        ? ApartmentStatus.MORTGAGE
        : dto.paymentMethod === 'INSTALLMENT'
          ? ApartmentStatus.INSTALLMENT
          : ApartmentStatus.SOLD;

    const [contract] = await this.prisma.$transaction(async (tx) => {
      const number = dto.number?.trim()
        ? await this.crmSettings.reserveManualNumber(tx, projectId, dto.number)
        : await this.crmSettings.allocateContractNumber(tx, projectId);

      const created = await tx.contract.create({
        data: {
          projectId,
          apartmentId: dto.apartmentId,
          customerId: dto.customerId,
          managerId: dto.managerId ?? developerId,
          brokerId: dto.brokerId,
          number,
          status: fullyPaidUpfront ? 'COMPLETED' : 'ACTIVE',
          paymentMethod: dto.paymentMethod,
          currency,
          exchangeRate: rate,
          totalAmount: total,
          firstPaymentAmount: firstPayment,
          monthlyAmount,
          discountAmount: round2(dec(dto.discountAmount ?? 0)),
          pricePerM2:
            dto.pricePerM2 !== undefined ? round2(dec(dto.pricePerM2)) : null,
          penaltyRatePerDay: dto.penaltyRatePerDay ?? null,
          penaltyGraceDays: dto.penaltyGraceDays ?? null,
          penaltyMaxPercent: dto.penaltyMaxPercent ?? null,
          totalPriceUzs,
          discountPercent,
          firstPaymentUzs,
          termMonths,
          paymentDay,
          monthlyAmountUzs:
            monthlyAmount !== null
              ? toUzs(monthlyAmount, currency, rate)
              : null,
          contractDate,
          notes: dto.notes,
        },
        include: CONTRACT_INCLUDE,
      });

      // Record the first / up-front payment so it is counted everywhere:
      // contract balance, customer cabinet and project analytics.
      if (firstPaymentUzs > 0n) {
        await tx.customerPayment.create({
          data: {
            customerId: dto.customerId,
            contractId: created.id,
            amountUzs: firstPaymentUzs,
            paidAt: contractDate,
            type: fullyPaidUpfront ? 'FULL' : 'DEPOSIT',
            comment: 'Первоначальный взнос',
          },
        });
      }

      // Generate payment schedule (installments after the first payment)
      const scheduleItems = this.generateSchedule(
        created.id,
        total,
        firstPayment,
        termMonths,
        contractDate,
        paymentDay,
        currency,
        rate,
      );
      if (scheduleItems.length > 0) {
        await tx.paymentScheduleItem.createMany({ data: scheduleItems });
      }

      // Update apartment status
      await tx.apartmentUnit.update({
        where: { id: dto.apartmentId },
        data: { status: aptStatus },
      });

      return [created];
    });

    await this.audit(
      projectId,
      'CONTRACT',
      contract.id,
      'CREATED',
      `Создан договор №${contract.number} на ${total.toNumber().toLocaleString('ru-RU')} ${currency === 'USD' ? 'USD' : 'сум'}`,
      developerId,
    );

    return this.findOne(projectId, contract.id, developerId);
  }

  async update(
    projectId: number,
    contractId: number,
    developerId: number,
    dto: UpdateContractDto,
  ) {
    await this.assertMember(projectId, developerId);

    const existing = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
    });
    if (!existing) throw new NotFoundException('Contract not found');

    if (dto.currency !== undefined && dto.currency !== existing.currency) {
      throw new BadRequestException(
        'Валюту договора изменить нельзя: отмените договор и оформите новый',
      );
    }
    const currency = existing.currency;
    const places = currency === 'UZS' ? 0 : 2;
    const money = (v: number) =>
      dec(v).toDecimalPlaces(places, Prisma.Decimal.ROUND_HALF_UP);

    let rate = existing.exchangeRate;
    if (dto.exchangeRate !== undefined && currency === 'USD') {
      rate = dec(dto.exchangeRate);
    }
    const rateChanged =
      currency === 'USD' &&
      rate !== null &&
      !rate.equals(existing.exchangeRate ?? 0);

    // Новые суммы в валюте договора (старые поля *Uzs — только для договоров в сумах)
    const newTotal =
      dto.totalAmount !== undefined
        ? money(dto.totalAmount)
        : dto.totalPriceUzs !== undefined && currency === 'UZS'
          ? money(dto.totalPriceUzs)
          : undefined;
    const newFirst =
      dto.firstPaymentAmount !== undefined
        ? money(dto.firstPaymentAmount)
        : dto.firstPaymentUzs !== undefined && currency === 'UZS'
          ? money(dto.firstPaymentUzs)
          : undefined;

    const total = newTotal ?? existing.totalAmount;
    const first = newFirst ?? existing.firstPaymentAmount;

    // If status changes to CANCELED — free the apartment
    const data: Prisma.ContractUpdateInput = {};
    if (dto.status) data.status = dto.status;
    if (dto.notes !== undefined) data.notes = dto.notes;
    if (newTotal !== undefined || rateChanged) {
      data.totalAmount = total;
      data.totalPriceUzs = toUzs(total, currency, rate);
    }
    if (newFirst !== undefined || rateChanged) {
      data.firstPaymentAmount = first;
      data.firstPaymentUzs = toUzs(first, currency, rate);
    }
    if (rateChanged) {
      data.exchangeRate = rate;
      if (existing.monthlyAmount !== null) {
        data.monthlyAmountUzs = toUzs(existing.monthlyAmount, currency, rate);
      }
    }
    if (dto.discountPercent !== undefined)
      data.discountPercent = dto.discountPercent;
    if (dto.discountAmount !== undefined)
      data.discountAmount = round2(dec(dto.discountAmount));
    if (dto.pricePerM2 !== undefined)
      data.pricePerM2 = round2(dec(dto.pricePerM2));
    if (dto.penaltyRatePerDay !== undefined)
      data.penaltyRatePerDay = dto.penaltyRatePerDay;
    if (dto.penaltyGraceDays !== undefined)
      data.penaltyGraceDays = dto.penaltyGraceDays;
    if (dto.penaltyMaxPercent !== undefined)
      data.penaltyMaxPercent = dto.penaltyMaxPercent;
    if (dto.termMonths !== undefined) data.termMonths = dto.termMonths;
    if (dto.paymentMethod !== undefined) data.paymentMethod = dto.paymentMethod;
    if (dto.paymentDay !== undefined) data.paymentDay = dto.paymentDay;

    // Взнос записан платежом в сумах — держим его равным взносу договора (и при смене курса)
    const newFirstUzs =
      newFirst !== undefined || rateChanged
        ? toUzs(first, currency, rate)
        : undefined;

    let newNumber: string | undefined;
    await this.prisma.$transaction(async (tx) => {
      if (dto.number !== undefined && dto.number.trim() !== existing.number) {
        newNumber = await this.crmSettings.reserveManualNumber(
          tx,
          projectId,
          dto.number,
          contractId,
        );
        data.number = newNumber;
      }
      await tx.contract.update({ where: { id: contractId }, data });

      // Новый курс — пересчитываем эквивалент в сумах у строк графика
      if (rateChanged && rate) {
        const items = await tx.paymentScheduleItem.findMany({
          where: { contractId },
          select: { id: true, amount: true },
        });
        for (const item of items) {
          await tx.paymentScheduleItem.update({
            where: { id: item.id },
            data: { amountUzs: toUzs(item.amount, currency, rate) },
          });
        }
      }

      // Shift the due day of all UNPAID installments to the new payment day,
      // keeping each item's month/year (paid items stay as history).
      if (dto.paymentDay !== undefined) {
        const day = dto.paymentDay;
        const items = await tx.paymentScheduleItem.findMany({
          where: { contractId, isPaid: false },
        });
        for (const item of items) {
          const d = new Date(item.dueDate);
          const daysInMonth = new Date(
            d.getFullYear(),
            d.getMonth() + 1,
            0,
          ).getDate();
          d.setDate(Math.min(day, daysInMonth));
          await tx.paymentScheduleItem.update({
            where: { id: item.id },
            data: { dueDate: d },
          });
        }
      }

      // Keep the recorded first-payment in sync when it is edited, so the
      // contract balance / analytics stay correct.
      if (newFirstUzs !== undefined) {
        const newFirst = newFirstUzs;
        const deposit = await tx.customerPayment.findFirst({
          where: {
            contractId,
            comment: 'Первоначальный взнос',
          },
          orderBy: { paidAt: 'asc' },
        });
        if (deposit) {
          if (newFirst > 0n) {
            await tx.customerPayment.update({
              where: { id: deposit.id },
              data: { amountUzs: newFirst },
            });
          } else {
            await tx.customerPayment.delete({ where: { id: deposit.id } });
          }
        } else if (newFirst > 0n) {
          await tx.customerPayment.create({
            data: {
              customerId: existing.customerId,
              contractId,
              amountUzs: newFirst,
              paidAt: existing.contractDate,
              type: 'DEPOSIT',
              comment: 'Первоначальный взнос',
            },
          });
        }
      }

      if (dto.status === 'CANCELED') {
        await tx.apartmentUnit.update({
          where: { id: existing.apartmentId },
          data: { status: ApartmentStatus.AVAILABLE },
        });
      }
    });

    // Пишем в журнал, что именно изменили
    const changes: string[] = [];
    const fmt = (v: Prisma.Decimal) => v.toNumber().toLocaleString('ru-RU');
    if (newTotal !== undefined && !newTotal.equals(existing.totalAmount))
      changes.push(
        `сумма: ${fmt(existing.totalAmount)} → ${fmt(newTotal)} ${currency}`,
      );
    if (newFirst !== undefined && !newFirst.equals(existing.firstPaymentAmount))
      changes.push(
        `взнос: ${fmt(existing.firstPaymentAmount)} → ${fmt(newFirst)} ${currency}`,
      );
    if (rateChanged)
      changes.push(
        `курс: ${existing.exchangeRate ? fmt(existing.exchangeRate) : '—'} → ${rate ? fmt(rate) : '—'}`,
      );
    if (newNumber !== undefined)
      changes.push(`номер: ${existing.number} → ${newNumber}`);
    if (dto.termMonths !== undefined && dto.termMonths !== existing.termMonths)
      changes.push(`срок: ${existing.termMonths} → ${dto.termMonths} мес.`);
    if (
      dto.paymentMethod !== undefined &&
      dto.paymentMethod !== existing.paymentMethod
    )
      changes.push(
        `способ оплаты: ${existing.paymentMethod} → ${dto.paymentMethod}`,
      );
    if (dto.status !== undefined && dto.status !== existing.status)
      changes.push(`статус: ${existing.status} → ${dto.status}`);
    if (dto.paymentDay !== undefined && dto.paymentDay !== existing.paymentDay)
      changes.push(
        `день платежа: ${existing.paymentDay ?? '—'} → ${dto.paymentDay}`,
      );
    if (changes.length) {
      await this.audit(
        projectId,
        'CONTRACT',
        contractId,
        'UPDATED',
        `Договор №${existing.number}: ${changes.join('; ')}`,
        developerId,
      );
    }

    return this.findOne(projectId, contractId, developerId);
  }

  async remove(projectId: number, contractId: number, developerId: number) {
    await this.assertMember(projectId, developerId);

    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
    });
    if (!contract) throw new NotFoundException('Contract not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.contract.delete({ where: { id: contractId } });
      // Free the apartment
      await tx.apartmentUnit.update({
        where: { id: contract.apartmentId },
        data: { status: ApartmentStatus.AVAILABLE },
      });
    });
  }

  // ── Payments ──────────────────────────────────────────────────────────────

  async addPayment(
    projectId: number,
    contractId: number,
    developerId: number,
    dto: AddPaymentDto,
  ) {
    await this.assertMember(projectId, developerId);

    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
      include: { customer: true },
    });
    if (!contract) throw new NotFoundException('Contract not found');

    const amountUzs = BigInt(Math.round(dto.amountUzs));
    const paidAt = new Date(dto.paidAt);

    await this.prisma.$transaction(async (tx) => {
      const payment = await tx.customerPayment.create({
        data: {
          customerId: contract.customerId,
          contractId,
          amountUzs,
          paidAt,
          type: dto.type ?? 'OTHER',
          method: dto.method ?? 'CASH',
          comment: dto.comment,
          receiptUrl: dto.receiptUrl,
        },
      });

      // Mark the earliest unpaid schedule item as paid
      const scheduleItem = await tx.paymentScheduleItem.findFirst({
        where: { contractId, isPaid: false },
        orderBy: { sortOrder: 'asc' },
      });
      if (scheduleItem) {
        await tx.paymentScheduleItem.update({
          where: { id: scheduleItem.id },
          data: { isPaid: true, paidAt, paymentId: payment.id },
        });
      }

      // Check if fully paid → mark contract COMPLETED and apartment SOLD
      const allPayments = await tx.customerPayment.findMany({
        where: { contractId },
        select: { amountUzs: true },
      });
      const totalPaid = allPayments.reduce((s, p) => s + p.amountUzs, 0n);
      if (totalPaid >= contract.totalPriceUzs) {
        await tx.contract.update({
          where: { id: contractId },
          data: { status: 'COMPLETED' },
        });
        await tx.apartmentUnit.update({
          where: { id: contract.apartmentId },
          data: { status: ApartmentStatus.SOLD },
        });
      }
    });

    await this.audit(
      projectId,
      'PAYMENT',
      contractId,
      'CREATED',
      `Платёж ${amountUzs.toLocaleString('ru-RU')} сум (${dto.method ?? 'CASH'}) по договору №${contract.number}`,
      developerId,
    );

    return this.findOne(projectId, contractId, developerId);
  }

  /** Edit a payment (fix sales-team mistakes: amount, date, comment). */
  async updatePayment(
    projectId: number,
    contractId: number,
    paymentId: number,
    developerId: number,
    dto: { amountUzs?: number; paidAt?: string; comment?: string | null },
  ) {
    await this.assertMember(projectId, developerId);
    const payment = await this.prisma.customerPayment.findFirst({
      where: { id: paymentId, contractId, contract: { projectId } },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    await this.prisma.customerPayment.update({
      where: { id: paymentId },
      data: {
        ...(dto.amountUzs != null
          ? { amountUzs: BigInt(Math.round(dto.amountUzs)) }
          : {}),
        ...(dto.paidAt ? { paidAt: new Date(dto.paidAt) } : {}),
        ...(dto.comment !== undefined ? { comment: dto.comment } : {}),
      },
    });

    if (
      dto.amountUzs != null &&
      BigInt(Math.round(dto.amountUzs)) !== payment.amountUzs
    ) {
      await this.audit(
        projectId,
        'PAYMENT',
        paymentId,
        'UPDATED',
        `Платёж изменён: ${payment.amountUzs.toLocaleString('ru-RU')} → ${Math.round(dto.amountUzs).toLocaleString('ru-RU')} сум`,
        developerId,
        {
          before: payment.amountUzs.toString(),
          after: Math.round(dto.amountUzs),
        },
      );
    } else {
      await this.audit(
        projectId,
        'PAYMENT',
        paymentId,
        'UPDATED',
        `Платёж от ${payment.paidAt.toLocaleDateString('ru-RU')} отредактирован (дата/комментарий)`,
        developerId,
      );
    }

    return this.findOne(projectId, contractId, developerId);
  }

  /** Manually edit a schedule row (e.g. 11 months of X and a big final payment). */
  async updateScheduleItem(
    projectId: number,
    contractId: number,
    itemId: number,
    developerId: number,
    dto: { amount?: number; amountUzs?: number; dueDate?: string },
  ) {
    await this.assertMember(projectId, developerId);
    const item = await this.prisma.paymentScheduleItem.findFirst({
      where: { id: itemId, contractId, contract: { projectId } },
      include: { contract: { select: { currency: true, exchangeRate: true } } },
    });
    if (!item) throw new NotFoundException('Schedule item not found');

    // Сумма строки в валюте договора; amountUzs — старый способ (для USD пересчитываем по курсу)
    const { currency, exchangeRate } = item.contract;
    const places = currency === 'UZS' ? 0 : 2;
    let amount: Prisma.Decimal | undefined;
    if (dto.amount != null) {
      amount = dec(dto.amount).toDecimalPlaces(
        places,
        Prisma.Decimal.ROUND_HALF_UP,
      );
    } else if (dto.amountUzs != null) {
      amount =
        currency === 'UZS'
          ? dec(Math.round(dto.amountUzs))
          : fromUzs(BigInt(Math.round(dto.amountUzs)), currency, exchangeRate);
    }
    if (amount !== undefined && amount.isNegative()) {
      throw new BadRequestException(
        'Сумма платежа не может быть отрицательной',
      );
    }

    await this.prisma.paymentScheduleItem.update({
      where: { id: itemId },
      data: {
        ...(amount !== undefined
          ? { amount, amountUzs: toUzs(amount, currency, exchangeRate) }
          : {}),
        ...(dto.dueDate ? { dueDate: new Date(dto.dueDate) } : {}),
      },
    });

    const unit = currency === 'UZS' ? 'сум' : 'USD';
    await this.audit(
      projectId,
      'SCHEDULE',
      itemId,
      'UPDATED',
      `График: платёж от ${item.dueDate.toLocaleDateString('ru-RU')} изменён` +
        (amount !== undefined
          ? ` (${Number(item.amount).toLocaleString('ru-RU')} → ${Number(amount).toLocaleString('ru-RU')} ${unit})`
          : ''),
      developerId,
    );

    return this.findOne(projectId, contractId, developerId);
  }

  async removePayment(
    projectId: number,
    contractId: number,
    paymentId: number,
    developerId: number,
  ) {
    await this.assertMember(projectId, developerId);

    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
    });
    if (!contract) throw new NotFoundException('Contract not found');

    const pay = await this.prisma.customerPayment.findFirst({
      where: { id: paymentId, contractId },
    });

    await this.prisma.$transaction(async (tx) => {
      // Unlink schedule item
      await tx.paymentScheduleItem.updateMany({
        where: { contractId, paymentId },
        data: { isPaid: false, paidAt: null, paymentId: null },
      });
      await tx.customerPayment.delete({ where: { id: paymentId } });
    });

    if (pay) {
      await this.audit(
        projectId,
        'PAYMENT',
        paymentId,
        'DELETED',
        `Удалён платёж ${pay.amountUzs.toLocaleString('ru-RU')} сум от ${pay.paidAt.toLocaleDateString('ru-RU')} (договор №${contract.number})`,
        developerId,
      );
    }

    return this.findOne(projectId, contractId, developerId);
  }

  /**
   * Расторжение договора / отмена рассрочки с возвратом средств.
   * Возврат записывается отрицательным платежом (уменьшает кассу и прибыль),
   * квартира освобождается, договор помечается CANCELED.
   */
  async cancelWithRefund(
    projectId: number,
    contractId: number,
    developerId: number,
    dto: {
      refundUzs?: number;
      method?: 'CASH' | 'P2P' | 'BANK';
      reason?: string;
    },
  ) {
    await this.assertMember(projectId, developerId);
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
      include: { payments: { select: { amountUzs: true } } },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    if (contract.status === 'CANCELED') {
      throw new BadRequestException('Договор уже расторгнут');
    }

    const paid = contract.payments.reduce((s, p) => s + p.amountUzs, 0n);
    const refund = BigInt(Math.max(0, Math.round(dto.refundUzs ?? 0)));
    if (refund > paid) {
      throw new BadRequestException(
        `Возврат не может превышать оплаченную сумму (${paid.toLocaleString('ru-RU')} сум)`,
      );
    }
    const method = (['CASH', 'P2P', 'BANK'] as const).includes(
      dto.method as 'CASH' | 'P2P' | 'BANK',
    )
      ? (dto.method as 'CASH' | 'P2P' | 'BANK')
      : 'CASH';

    await this.prisma.$transaction(async (tx) => {
      await tx.contract.update({
        where: { id: contractId },
        data: { status: 'CANCELED' },
      });
      await tx.apartmentUnit.update({
        where: { id: contract.apartmentId },
        data: { status: ApartmentStatus.AVAILABLE },
      });
      if (refund > 0n) {
        // отрицательный платёж = возврат из кассы
        await tx.customerPayment.create({
          data: {
            customerId: contract.customerId,
            contractId,
            amountUzs: -refund,
            paidAt: new Date(),
            type: 'OTHER',
            method,
            comment: `Возврат при расторжении${dto.reason ? ': ' + dto.reason.trim() : ''}`,
          },
        });
      }
    });

    await this.audit(
      projectId,
      'CONTRACT',
      contractId,
      'UPDATED',
      `Договор №${contract.number} расторгнут` +
        (refund > 0n
          ? `, возврат ${refund.toLocaleString('ru-RU')} сум (${method})`
          : ' без возврата') +
        (dto.reason ? `. Причина: ${dto.reason.trim()}` : ''),
      developerId,
    );

    return this.findOne(projectId, contractId, developerId);
  }

  // ── Stats for reports ─────────────────────────────────────────────────────

  async getProjectStats(projectId: number, developerId: number) {
    await this.assertMember(projectId, developerId);

    const [contracts, apartments, payAgg] = await Promise.all([
      this.prisma.contract.findMany({
        where: { projectId },
        select: {
          status: true,
          totalPriceUzs: true,
          paymentMethod: true,
          contractDate: true,
          managerId: true,
          manager: { select: { id: true, name: true } },
          payments: { select: { amountUzs: true } },
        },
      }),
      this.prisma.apartmentUnit.groupBy({
        by: ['status'],
        where: { projectId },
        _count: true,
      }),
      this.prisma.customerPayment.groupBy({
        by: ['method'],
        where: { customer: { projectId } },
        _sum: { amountUzs: true },
      }),
    ]);

    const totalSalesUzs = contracts
      .filter((c) => c.status !== 'CANCELED')
      .reduce((s, c) => s + c.totalPriceUzs, 0n);

    const totalCollectedUzs = contracts
      .filter((c) => c.status !== 'CANCELED')
      .reduce(
        (s, c) => s + c.payments.reduce((ps, p) => ps + p.amountUzs, 0n),
        0n,
      );

    const totalDebtUzs = totalSalesUzs - totalCollectedUzs;

    const byStatus = apartments.reduce(
      (acc, a) => {
        acc[a.status] = a._count;
        return acc;
      },
      {} as Record<string, number>,
    );

    // Sales by manager
    const managerMap = new Map<
      number,
      { name: string; count: number; totalUzs: bigint }
    >();
    for (const c of contracts) {
      if (!c.managerId || c.status === 'CANCELED') continue;
      const entry = managerMap.get(c.managerId) ?? {
        name: c.manager?.name ?? 'Unknown',
        count: 0,
        totalUzs: 0n,
      };
      entry.count++;
      entry.totalUzs += c.totalPriceUzs;
      managerMap.set(c.managerId, entry);
    }

    // Продажи по месяцам (последние 6)
    const now = new Date();
    const months: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      );
    }
    const msMap = new Map<string, { count: number; sum: bigint }>(
      months.map((m) => [m, { count: 0, sum: 0n }]),
    );
    for (const c of contracts) {
      if (c.status === 'CANCELED' || !c.contractDate) continue;
      const k = `${c.contractDate.getFullYear()}-${String(c.contractDate.getMonth() + 1).padStart(2, '0')}`;
      const e = msMap.get(k);
      if (e) {
        e.count++;
        e.sum += c.totalPriceUzs;
      }
    }
    const monthlySales = months.map((m) => ({
      month: m,
      count: msMap.get(m)!.count,
      sumUzs: msMap.get(m)!.sum.toString(),
    }));

    // Сборы по кассам (способ оплаты), net (возвраты уменьшают)
    const paymentMethods: Record<string, string> = {
      CASH: '0',
      P2P: '0',
      BANK: '0',
    };
    for (const p of payAgg) {
      paymentMethods[p.method] = (p._sum.amountUzs ?? 0n).toString();
    }

    return {
      totalSalesUzs: totalSalesUzs.toString(),
      totalCollectedUzs: totalCollectedUzs.toString(),
      totalDebtUzs: totalDebtUzs.toString(),
      contractsCount: contracts.filter((c) => c.status !== 'CANCELED').length,
      apartmentsByStatus: byStatus,
      salesByManager: Array.from(managerMap.entries()).map(([id, v]) => ({
        managerId: id,
        name: v.name,
        count: v.count,
        totalUzs: v.totalUzs.toString(),
      })),
      monthlySales,
      paymentMethods,
    };
  }

  // ── Upcoming payments forecast ────────────────────────────────────────────

  async getPaymentForecast(projectId: number, developerId: number, months = 6) {
    await this.assertMember(projectId, developerId);

    const now = new Date();
    const until = new Date(now);
    until.setMonth(until.getMonth() + months);

    const items = await this.prisma.paymentScheduleItem.findMany({
      where: {
        contract: { projectId, status: { in: ['ACTIVE', 'BOOKED'] } },
        isPaid: false,
        dueDate: { gte: now, lte: until },
      },
      orderBy: { dueDate: 'asc' },
      select: { dueDate: true, amountUzs: true },
    });

    // Group by month
    const byMonth = new Map<string, bigint>();
    for (const item of items) {
      const key = `${item.dueDate.getFullYear()}-${String(item.dueDate.getMonth() + 1).padStart(2, '0')}`;
      byMonth.set(key, (byMonth.get(key) ?? 0n) + item.amountUzs);
    }

    return Array.from(byMonth.entries()).map(([month, amountUzs]) => ({
      month,
      amountUzs: amountUzs.toString(),
    }));
  }
}
