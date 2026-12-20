import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ApartmentStatus,
  ContractStatus,
  Currency,
  PaymentMethod,
  PayMethod,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CrmSettingsService } from '../crm-settings/crm-settings.service';
import { ExchangeRateService } from '../crm-settings/exchange-rate.service';
import {
  convert,
  dec,
  fromUzs,
  round2,
  roundTo,
  splitEven,
  toUzs,
} from '../common/money';
import { customerBalance } from '../customers/customer-balance';
import { reallocateContract } from './payment-allocation';
import { expireBookings } from '../bookings/booking-expiry';
import { financeOf, FINANCE_SELECT } from './contract-finance';
import { CreateContractDto } from './dto/create-contract.dto';
import { UpdateContractDto } from './dto/update-contract.dto';
import { FilterContractDto } from './dto/filter-contract.dto';
import {
  AddPaymentDto,
  CancelContractDto,
  UpdatePaymentDto,
} from './dto/add-payment.dto';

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
      currency: true,
      amount: true,
      exchangeRate: true,
      contractAmount: true,
      amountUzs: true,
      paidAt: true,
      type: true,
      method: true,
      comment: true,
      receiptUrl: true,
      createdAt: true,
      overpayments: { select: { id: true, amount: true, currency: true } },
    },
  },
  paymentSchedule: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      id: true,
      dueDate: true,
      amount: true,
      amountUzs: true,
      paidAmount: true,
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
    private readonly rates: ExchangeRateService,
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
              // Без цифр в запросе условие по телефону совпало бы со всеми
              ...(search.replace(/\D/g, '').length >= 3
                ? [
                    {
                      customer: {
                        phone: { contains: search.replace(/\D/g, '') },
                      },
                    },
                  ]
                : []),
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

    // Оплачено, остаток и просрочка — единым расчётом (contract-finance)
    const now = new Date();
    const enriched = items.map((c) => ({ ...c, ...financeOf(c, now) }));

    return { items: enriched, total, page, limit };
  }

  async findOne(projectId: number, contractId: number, developerId: number) {
    await this.assertMember(projectId, developerId);

    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
      include: CONTRACT_INCLUDE,
    });
    if (!contract) throw new NotFoundException('Contract not found');

    const finance = financeOf(contract);
    const balance = await customerBalance(this.prisma, contract.customerId);
    // debtUzs — прежнее имя просрочки для старых клиентов API
    return {
      ...contract,
      ...finance,
      debtUzs: finance.overdueUzs,
      customerBalance: balance,
    };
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

    // Бронь держит квартиру за конкретным клиентом: другому её не оформить,
    // пока бронь не снята или не истекла.
    await expireBookings(this.prisma, projectId);
    const booking = await this.prisma.booking.findFirst({
      where: { apartmentId: dto.apartmentId, status: 'ACTIVE' },
      include: { customer: { select: { name: true } } },
    });
    if (booking && booking.customerId !== dto.customerId) {
      throw new ConflictException(
        `Квартира забронирована за ${booking.customer.name} до ${booking.expiresAt.toLocaleDateString('ru-RU', { timeZone: 'Asia/Tashkent' })}. Снимите бронь или оформите договор на этого клиента.`,
      );
    }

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
      if (firstPayment.gt(0)) {
        await tx.customerPayment.create({
          data: {
            customerId: dto.customerId,
            contractId: created.id,
            currency,
            amount: firstPayment,
            exchangeRate: rate,
            contractAmount: firstPayment,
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

      // Бронь этого клиента на квартиру превращается в договор
      await tx.booking.updateMany({
        where: {
          apartmentId: dto.apartmentId,
          customerId: dto.customerId,
          status: 'ACTIVE',
        },
        data: {
          status: 'CONVERTED',
          contractId: created.id,
          releasedAt: new Date(),
        },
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
        // Взнос хранится в валюте договора
        const depositData = {
          currency,
          amount: first,
          exchangeRate: currency === 'USD' ? rate : null,
          contractAmount: first,
          amountUzs: newFirstUzs,
        };
        const deposit = await tx.customerPayment.findFirst({
          where: {
            contractId,
            comment: 'Первоначальный взнос',
          },
          orderBy: { paidAt: 'asc' },
        });
        if (deposit) {
          if (first.gt(0)) {
            await tx.customerPayment.update({
              where: { id: deposit.id },
              data: depositData,
            });
          } else {
            await tx.customerPayment.delete({ where: { id: deposit.id } });
          }
        } else if (first.gt(0)) {
          await tx.customerPayment.create({
            data: {
              ...depositData,
              customerId: existing.customerId,
              contractId,
              paidAt: existing.contractDate,
              type: 'DEPOSIT',
              comment: 'Первоначальный взнос',
            },
          });
        }
      }

      // Сумма, взнос или курс изменились — перераспределяем оплаты по графику
      if (newTotal !== undefined || newFirst !== undefined || rateChanged) {
        const { totalPaid } = await reallocateContract(tx, contractId);
        await this.syncCompletion(
          tx,
          {
            id: contractId,
            status: dto.status ?? existing.status,
            totalAmount: total,
            apartmentId: existing.apartmentId,
            paymentMethod: dto.paymentMethod ?? existing.paymentMethod,
          },
          totalPaid,
        );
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

  // ── Платежи ───────────────────────────────────────────────────────────────

  /**
   * Курс для платежа в USD или по USD-договору: из запроса, иначе курс компании,
   * иначе курс ЦБ на дату платежа, иначе курс договора.
   */
  private async paymentRate(
    projectId: number,
    explicit: number | undefined,
    paidAt: Date,
    contractRate: Prisma.Decimal | null,
  ): Promise<Prisma.Decimal | null> {
    if (explicit !== undefined) return dec(explicit);
    const settings = await this.crmSettings.get(projectId);
    if (settings.usdRate) return settings.usdRate;
    const cbu = await this.rates.usd(paidAt.toISOString().slice(0, 10));
    if (cbu?.rate) return dec(cbu.rate);
    return contractRate;
  }

  /** Договор оплачен полностью → «Завершён»; снова появился долг → «Активный». */
  private async syncCompletion(
    tx: Prisma.TransactionClient,
    contract: {
      id: number;
      status: ContractStatus;
      totalAmount: Prisma.Decimal;
      apartmentId: number;
      paymentMethod: PaymentMethod;
    },
    totalPaid: Prisma.Decimal,
  ) {
    const open = contract.status === 'ACTIVE' || contract.status === 'BOOKED';
    if (
      open &&
      contract.totalAmount.gt(0) &&
      totalPaid.gte(contract.totalAmount)
    ) {
      await tx.contract.update({
        where: { id: contract.id },
        data: { status: 'COMPLETED' },
      });
      await tx.apartmentUnit.update({
        where: { id: contract.apartmentId },
        data: { status: ApartmentStatus.SOLD },
      });
    } else if (
      contract.status === 'COMPLETED' &&
      totalPaid.lt(contract.totalAmount)
    ) {
      await tx.contract.update({
        where: { id: contract.id },
        data: { status: 'ACTIVE' },
      });
      if (
        contract.paymentMethod === 'INSTALLMENT' ||
        contract.paymentMethod === 'MORTGAGE'
      ) {
        await tx.apartmentUnit.update({
          where: { id: contract.apartmentId },
          data: {
            status:
              contract.paymentMethod === 'MORTGAGE'
                ? ApartmentStatus.MORTGAGE
                : ApartmentStatus.INSTALLMENT,
          },
        });
      }
    }
  }

  private fmtMoney(v: Prisma.Decimal, currency: Currency) {
    return `${v.toNumber().toLocaleString('ru-RU')} ${currency === 'USD' ? 'USD' : 'сум'}`;
  }

  private static readonly METHOD_LABEL: Record<PayMethod, string> = {
    CASH: 'наличные',
    TERMINAL: 'терминал',
    P2P: 'P2P',
    BANK: 'банк',
    BALANCE: 'с баланса клиента',
  };

  /**
   * Принять оплату по договору. Сумма в любой валюте пересчитывается в валюту
   * договора и распределяется по графику (FIFO). Сумма сверх остатка по
   * договору зачисляется на баланс клиента (или отклоняется, если overpayment=REJECT).
   * Способ BALANCE списывает деньги с баланса клиента.
   */
  async addPayment(
    projectId: number,
    contractId: number,
    developerId: number,
    dto: AddPaymentDto,
  ) {
    await this.assertMember(projectId, developerId);

    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
      select: {
        id: true,
        number: true,
        status: true,
        customerId: true,
        apartmentId: true,
        paymentMethod: true,
        currency: true,
        exchangeRate: true,
        totalAmount: true,
        payments: { select: { contractAmount: true } },
      },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    if (contract.status === 'CANCELED') {
      throw new BadRequestException(
        'Договор расторгнут — оплату принять нельзя',
      );
    }

    const method: PayMethod = dto.method ?? 'CASH';
    const legacy = dto.amount === undefined;
    const payCur: Currency = legacy
      ? 'UZS'
      : (dto.currency ?? contract.currency);
    const amount = roundTo(dec(legacy ? dto.amountUzs : dto.amount), payCur);
    if (amount.lte(0))
      throw new BadRequestException('Сумма должна быть больше нуля');
    const paidAt = new Date(dto.paidAt);

    const needsRate = payCur === 'USD' || contract.currency === 'USD';
    const rate = needsRate
      ? await this.paymentRate(
          projectId,
          dto.exchangeRate,
          paidAt,
          contract.exchangeRate,
        )
      : null;
    if (needsRate && !rate) {
      throw new BadRequestException('Укажите курс (сумов за 1 USD)');
    }

    const contractValue = convert(amount, payCur, contract.currency, rate);
    const amountUzs = toUzs(amount, payCur, rate);
    const paid = contract.payments.reduce(
      (s, p) => s.add(p.contractAmount),
      dec(0),
    );
    const remaining = contract.totalAmount.sub(paid);

    // Сколько идёт в договор и сколько — на баланс
    let partAmount = amount;
    let partContract = contractValue;
    let partUzs = amountUzs;
    let excess = dec(0);
    let excessUzs = 0n;
    if (contractValue.gt(remaining)) {
      if (remaining.lte(0)) {
        throw new BadRequestException(
          'Договор уже полностью оплачен. Аванс зачислите на баланс клиента',
        );
      }
      if (method === 'BALANCE' || dto.overpayment === 'REJECT') {
        throw new BadRequestException(
          `Сумма больше остатка по договору (${this.fmtMoney(remaining, contract.currency)})`,
        );
      }
      partContract = remaining;
      partAmount =
        payCur === contract.currency
          ? remaining
          : convert(remaining, contract.currency, payCur, rate);
      if (partAmount.gt(amount)) partAmount = amount;
      excess = amount.sub(partAmount);
      partUzs = toUzs(partAmount, payCur, rate);
      excessUzs = amountUzs - partUzs;
    }

    const payment = await this.prisma.$transaction(async (tx) => {
      if (method === 'BALANCE') {
        const balance = await customerBalance(tx, contract.customerId);
        if (balance[payCur].lt(amount)) {
          throw new BadRequestException(
            `На балансе клиента ${this.fmtMoney(balance[payCur], payCur)} — недостаточно`,
          );
        }
      }
      const created = await tx.customerPayment.create({
        data: {
          customerId: contract.customerId,
          contractId,
          currency: payCur,
          amount: partAmount,
          exchangeRate: rate,
          contractAmount: partContract,
          amountUzs: partUzs,
          paidAt,
          type: dto.type ?? 'INSTALLMENT',
          method,
          comment: dto.comment?.trim() || null,
          receiptUrl: dto.receiptUrl,
        },
      });
      if (excess.gt(0)) {
        await tx.customerPayment.create({
          data: {
            customerId: contract.customerId,
            contractId: null,
            currency: payCur,
            amount: excess,
            exchangeRate: rate,
            contractAmount: dec(0),
            amountUzs: excessUzs,
            paidAt,
            type: 'BALANCE',
            method,
            comment: `Переплата по договору №${contract.number}`,
            balanceSourceId: created.id,
          },
        });
      }
      const { totalPaid } = await reallocateContract(tx, contractId);
      await this.syncCompletion(tx, contract, totalPaid);
      return created;
    });

    await this.audit(
      projectId,
      'PAYMENT',
      payment.id,
      'CREATED',
      `Платёж ${this.fmtMoney(amount, payCur)} (${ContractsService.METHOD_LABEL[method]}) по договору №${contract.number}` +
        (excess.gt(0)
          ? `, на баланс клиента ${this.fmtMoney(excess, payCur)}`
          : ''),
      developerId,
    );

    return this.findOne(projectId, contractId, developerId);
  }

  /** Исправить платёж: сумма, курс, дата, касса, комментарий. */
  async updatePayment(
    projectId: number,
    contractId: number,
    paymentId: number,
    developerId: number,
    dto: UpdatePaymentDto,
  ) {
    await this.assertMember(projectId, developerId);
    const payment = await this.prisma.customerPayment.findFirst({
      where: { id: paymentId, contractId, contract: { projectId } },
      include: {
        overpayments: { select: { id: true } },
        contract: {
          select: {
            id: true,
            number: true,
            status: true,
            customerId: true,
            apartmentId: true,
            paymentMethod: true,
            currency: true,
            totalAmount: true,
          },
        },
      },
    });
    if (!payment || !payment.contract) {
      throw new NotFoundException('Payment not found');
    }
    const contract = payment.contract;

    let newAmount: Prisma.Decimal | undefined;
    if (dto.amount !== undefined)
      newAmount = roundTo(dec(dto.amount), payment.currency);
    else if (dto.amountUzs !== undefined) {
      if (payment.currency !== 'UZS') {
        throw new BadRequestException(
          'Платёж в USD — укажите сумму в долларах (amount)',
        );
      }
      newAmount = dec(Math.round(dto.amountUzs));
    }
    const rateChanged =
      dto.exchangeRate !== undefined &&
      !dec(dto.exchangeRate).equals(payment.exchangeRate ?? 0);
    const moneyChanged =
      (newAmount !== undefined && !newAmount.equals(payment.amount)) ||
      rateChanged;

    if (moneyChanged && payment.amount.lt(0)) {
      throw new BadRequestException(
        'Возврат нельзя изменить — удалите его и оформите заново',
      );
    }
    if (moneyChanged && payment.overpayments.length) {
      throw new BadRequestException(
        'Часть этого платежа ушла на баланс клиента. Удалите платёж и внесите его заново',
      );
    }

    const amount = newAmount ?? payment.amount;
    const rate =
      dto.exchangeRate !== undefined
        ? dec(dto.exchangeRate)
        : payment.exchangeRate;
    const method = dto.method ?? payment.method;
    const needsRate = payment.currency === 'USD' || contract.currency === 'USD';
    if (needsRate && !rate)
      throw new BadRequestException('Укажите курс (сумов за 1 USD)');
    const contractAmount = moneyChanged
      ? convert(amount, payment.currency, contract.currency, rate)
      : payment.contractAmount;
    const amountUzs = moneyChanged
      ? toUzs(amount, payment.currency, rate)
      : payment.amountUzs;

    await this.prisma.$transaction(async (tx) => {
      if (moneyChanged) {
        const others = await tx.customerPayment.aggregate({
          where: { contractId, id: { not: paymentId } },
          _sum: { contractAmount: true },
        });
        const left = contract.totalAmount.sub(others._sum.contractAmount ?? 0);
        if (contractAmount.gt(left)) {
          throw new BadRequestException(
            `Сумма больше остатка по договору (${this.fmtMoney(left, contract.currency)})`,
          );
        }
      }
      if (
        method === 'BALANCE' &&
        (moneyChanged || payment.method !== 'BALANCE')
      ) {
        const balance = await customerBalance(tx, contract.customerId);
        const available = balance[payment.currency].add(
          payment.method === 'BALANCE' ? payment.amount : 0,
        );
        if (available.lt(amount)) {
          throw new BadRequestException(
            `На балансе клиента ${this.fmtMoney(available, payment.currency)} — недостаточно`,
          );
        }
      }
      await tx.customerPayment.update({
        where: { id: paymentId },
        data: {
          amount,
          exchangeRate: rate,
          contractAmount,
          amountUzs,
          method,
          ...(dto.paidAt ? { paidAt: new Date(dto.paidAt) } : {}),
          ...(dto.comment !== undefined ? { comment: dto.comment } : {}),
        },
      });
      const { totalPaid } = await reallocateContract(tx, contractId);
      await this.syncCompletion(tx, contract, totalPaid);
    });

    const parts: string[] = [];
    if (moneyChanged)
      parts.push(
        `${this.fmtMoney(payment.amount, payment.currency)} → ${this.fmtMoney(amount, payment.currency)}` +
          (rateChanged ? `, курс ${rate?.toString()}` : ''),
      );
    if (method !== payment.method)
      parts.push(
        `касса: ${ContractsService.METHOD_LABEL[payment.method]} → ${ContractsService.METHOD_LABEL[method]}`,
      );
    if (dto.paidAt)
      parts.push(`дата: ${new Date(dto.paidAt).toLocaleDateString('ru-RU')}`);
    if (dto.comment !== undefined) parts.push('комментарий');
    await this.audit(
      projectId,
      'PAYMENT',
      paymentId,
      'UPDATED',
      `Платёж по договору №${contract.number} изменён: ${parts.join('; ') || 'без изменений'}`,
      developerId,
      moneyChanged
        ? {
            before: payment.amount.toString(),
            after: amount.toString(),
            currency: payment.currency,
          }
        : undefined,
    );

    return this.findOne(projectId, contractId, developerId);
  }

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

    await this.prisma.$transaction(async (tx) => {
      await tx.paymentScheduleItem.update({
        where: { id: itemId },
        data: {
          ...(amount !== undefined
            ? { amount, amountUzs: toUzs(amount, currency, exchangeRate) }
            : {}),
          ...(dto.dueDate ? { dueDate: new Date(dto.dueDate) } : {}),
        },
      });
      // Сумма строки изменилась — оплаты перераспределяются по графику заново
      if (amount !== undefined) await reallocateContract(tx, contractId);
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
      select: {
        id: true,
        number: true,
        status: true,
        customerId: true,
        apartmentId: true,
        paymentMethod: true,
        totalAmount: true,
      },
    });
    if (!contract) throw new NotFoundException('Contract not found');

    const pay = await this.prisma.customerPayment.findFirst({
      where: { id: paymentId, contractId },
      include: { overpayments: { select: { amount: true, currency: true } } },
    });
    if (!pay) throw new NotFoundException('Payment not found');

    await this.prisma.$transaction(async (tx) => {
      // Удаление не должно уводить баланс клиента в минус
      const balanceLoss: Record<Currency, Prisma.Decimal> = {
        UZS: dec(0),
        USD: dec(0),
      };
      for (const o of pay.overpayments) {
        balanceLoss[o.currency] = balanceLoss[o.currency].add(o.amount);
      }
      if (pay.method === 'BALANCE' && pay.amount.lt(0)) {
        // возврат «на баланс» — удаляя его, забираем деньги с баланса
        balanceLoss[pay.currency] = balanceLoss[pay.currency].add(
          pay.amount.neg(),
        );
      }
      if (balanceLoss.UZS.gt(0) || balanceLoss.USD.gt(0)) {
        const balance = await customerBalance(tx, contract.customerId);
        for (const cur of ['UZS', 'USD'] as const) {
          if (balance[cur].lt(balanceLoss[cur])) {
            throw new BadRequestException(
              'Деньги с баланса клиента по этому платежу уже потрачены. Сначала удалите списание с баланса',
            );
          }
        }
      }
      // Зачисление переплаты удалится каскадом
      await tx.customerPayment.delete({ where: { id: paymentId } });
      const { totalPaid } = await reallocateContract(tx, contractId);
      await this.syncCompletion(tx, contract, totalPaid);
    });

    await this.audit(
      projectId,
      'PAYMENT',
      paymentId,
      'DELETED',
      `Удалён платёж ${this.fmtMoney(pay.amount, pay.currency)} от ${pay.paidAt.toLocaleDateString('ru-RU')} (договор №${contract.number})`,
      developerId,
    );

    return this.findOne(projectId, contractId, developerId);
  }

  /**
   * Расторжение договора / отмена рассрочки с возвратом средств.
   * Возврат записывается отрицательным платежом (уменьшает кассу и прибыль),
   * квартира освобождается, договор помечается CANCELED. Возврат способом
   * BALANCE не трогает кассу: деньги остаются на балансе клиента
   * (например, для покупки другой квартиры).
   */
  async cancelWithRefund(
    projectId: number,
    contractId: number,
    developerId: number,
    dto: CancelContractDto,
  ) {
    await this.assertMember(projectId, developerId);
    const contract = await this.prisma.contract.findFirst({
      where: { id: contractId, projectId },
      include: { payments: { select: { contractAmount: true } } },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    if (contract.status === 'CANCELED') {
      throw new BadRequestException('Договор уже расторгнут');
    }

    const paid = contract.payments.reduce(
      (s, p) => s.add(p.contractAmount),
      dec(0),
    );
    const legacy = dto.refund === undefined;
    const refCur: Currency = legacy
      ? 'UZS'
      : (dto.currency ?? contract.currency);
    const refund = roundTo(
      dec(legacy ? (dto.refundUzs ?? 0) : dto.refund),
      refCur,
    );
    if (refund.lt(0))
      throw new BadRequestException(
        'Сумма возврата не может быть отрицательной',
      );
    const method: PayMethod = dto.method ?? 'CASH';

    const needsRate =
      refund.gt(0) && (refCur === 'USD' || contract.currency === 'USD');
    const rate = needsRate
      ? await this.paymentRate(
          projectId,
          dto.exchangeRate,
          new Date(),
          contract.exchangeRate,
        )
      : null;
    if (needsRate && !rate)
      throw new BadRequestException('Укажите курс (сумов за 1 USD)');
    const refundContract = refund.gt(0)
      ? convert(refund, refCur, contract.currency, rate)
      : dec(0);
    if (refundContract.gt(paid)) {
      throw new BadRequestException(
        `Возврат не может превышать оплаченную сумму (${this.fmtMoney(paid, contract.currency)})`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.contract.update({
        where: { id: contractId },
        data: { status: 'CANCELED' },
      });
      await tx.apartmentUnit.update({
        where: { id: contract.apartmentId },
        data: { status: ApartmentStatus.AVAILABLE },
      });
      if (refund.gt(0)) {
        // отрицательный платёж = возврат из кассы (или на баланс клиента)
        await tx.customerPayment.create({
          data: {
            customerId: contract.customerId,
            contractId,
            currency: refCur,
            amount: refund.neg(),
            exchangeRate: rate,
            contractAmount: refundContract.neg(),
            amountUzs: -toUzs(refund, refCur, rate),
            paidAt: new Date(),
            type: 'OTHER',
            method,
            comment:
              (method === 'BALANCE'
                ? 'Возврат на баланс клиента при расторжении'
                : 'Возврат при расторжении') +
              (dto.reason ? ': ' + dto.reason.trim() : ''),
          },
        });
      }
      await reallocateContract(tx, contractId);
    });

    await this.audit(
      projectId,
      'CONTRACT',
      contractId,
      'UPDATED',
      `Договор №${contract.number} расторгнут` +
        (refund.gt(0)
          ? `, возврат ${this.fmtMoney(refund, refCur)} (${ContractsService.METHOD_LABEL[method]})`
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
          ...FINANCE_SELECT,
          totalPriceUzs: true,
          paymentMethod: true,
          managerId: true,
          manager: { select: { id: true, name: true } },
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

    // Собрано и остаток — единым расчётом по договорам
    const now = new Date();
    const finances = contracts
      .filter((c) => c.status !== 'CANCELED')
      .map((c) => financeOf(c, now));
    const totalCollectedUzs = finances.reduce((s, f) => s + f.paidUzs, 0n);
    const totalDebtUzs = finances.reduce((s, f) => s + f.remainingUzs, 0n);
    const totalOverdueUzs = finances.reduce((s, f) => s + f.overdueUzs, 0n);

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

    // Сборы по кассам (способ оплаты), net (возвраты уменьшают).
    // BALANCE — не касса: эти деньги уже учтены, когда пришли на баланс.
    const paymentMethods: Record<string, string> = {
      CASH: '0',
      TERMINAL: '0',
      P2P: '0',
      BANK: '0',
    };
    for (const p of payAgg) {
      if (p.method === 'BALANCE') continue;
      paymentMethods[p.method] = (p._sum.amountUzs ?? 0n).toString();
    }

    return {
      totalSalesUzs: totalSalesUzs.toString(),
      totalCollectedUzs: totalCollectedUzs.toString(),
      totalDebtUzs: totalDebtUzs.toString(),
      totalOverdueUzs: totalOverdueUzs.toString(),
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
      select: {
        dueDate: true,
        amount: true,
        paidAmount: true,
        contract: { select: { currency: true, exchangeRate: true } },
      },
    });

    // Group by month: ожидаем только непокрытую часть строки (частичные оплаты учтены)
    const byMonth = new Map<string, bigint>();
    for (const item of items) {
      const left = item.amount.sub(item.paidAmount);
      if (left.lte(0)) continue;
      const { currency, exchangeRate } = item.contract;
      if (currency === 'USD' && !exchangeRate) continue;
      const key = `${item.dueDate.getFullYear()}-${String(item.dueDate.getMonth() + 1).padStart(2, '0')}`;
      byMonth.set(
        key,
        (byMonth.get(key) ?? 0n) + toUzs(left, currency, exchangeRate),
      );
    }

    return Array.from(byMonth.entries()).map(([month, amountUzs]) => ({
      month,
      amountUzs: amountUzs.toString(),
    }));
  }
}
