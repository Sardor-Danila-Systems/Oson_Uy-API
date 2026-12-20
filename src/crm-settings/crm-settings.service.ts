import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProjectCrmSettings } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { UpdateCrmSettingsDto } from './dto/update-crm-settings.dto';

type Tx = Prisma.TransactionClient;

/** Префикс по умолчанию: первые 3 буквы названия проекта, «Avenue Plaza» → «AVE». */
export function defaultContractPrefix(projectName: string | null | undefined) {
  const prefix = (projectName ?? '')
    .replace(/[^A-Za-zА-Яа-яЁёЎўҚқҒғҲҳ]/g, '')
    .slice(0, 3)
    .toUpperCase();
  return prefix || 'CON';
}

export function formatContractNumber(prefix: string, n: number, pad: number) {
  const digits = pad > 0 ? String(n).padStart(pad, '0') : String(n);
  return prefix ? `${prefix}-${digits}` : digits;
}

/** Числовая часть номера: «AVE-12» → 12, «12/2026» → null (не наш формат). */
export function parseContractSequence(
  number: string,
  prefix: string,
): number | null {
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = prefix ? new RegExp(`^${escaped}-(\\d+)$`, 'i') : /^(\d+)$/;
  const m = number.trim().match(re);
  return m ? Number(m[1]) : null;
}

export interface PenaltyTerms {
  /** % от просроченной суммы в день */
  ratePerDay: Prisma.Decimal | null;
  graceDays: number;
  /** Потолок в % от просроченной суммы */
  maxPercent: Prisma.Decimal | null;
}

@Injectable()
export class CrmSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Настройки проекта; при первом обращении создаются со счётчиком после уже существующих номеров. */
  async get(
    projectId: number,
    tx: Tx = this.prisma,
  ): Promise<ProjectCrmSettings> {
    const existing = await tx.projectCrmSettings.findUnique({
      where: { projectId },
    });
    if (existing) return existing;

    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { name: true },
    });
    if (!project) throw new NotFoundException('Project not found');

    const prefix = defaultContractPrefix(project.name);
    const next = await this.nextFromExisting(tx, projectId, prefix);
    try {
      return await tx.projectCrmSettings.create({
        data: { projectId, contractNumberNext: next },
      });
    } catch (e) {
      // Параллельный запрос успел создать запись
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        return tx.projectCrmSettings.findUniqueOrThrow({
          where: { projectId },
        });
      }
      throw e;
    }
  }

  async view(projectId: number) {
    const settings = await this.get(projectId);
    const prefix = await this.effectivePrefix(projectId, settings);
    return {
      ...settings,
      effectivePrefix: prefix,
      nextContractNumber: formatContractNumber(
        prefix,
        settings.contractNumberNext,
        settings.contractNumberPad,
      ),
    };
  }

  async update(projectId: number, dto: UpdateCrmSettingsDto) {
    await this.get(projectId);
    const data: Prisma.ProjectCrmSettingsUpdateInput = {};
    if (dto.contractNumberPrefix !== undefined) {
      const p = dto.contractNumberPrefix?.trim();
      data.contractNumberPrefix = p ? p.toUpperCase() : null;
    }
    if (dto.contractNumberNext !== undefined)
      data.contractNumberNext = dto.contractNumberNext;
    if (dto.contractNumberPad !== undefined)
      data.contractNumberPad = dto.contractNumberPad;
    if (dto.defaultCurrency !== undefined)
      data.defaultCurrency = dto.defaultCurrency;
    if (dto.usdRate !== undefined) data.usdRate = dto.usdRate;
    if (dto.penaltyRatePerDay !== undefined)
      data.penaltyRatePerDay = dto.penaltyRatePerDay;
    if (dto.penaltyGraceDays !== undefined)
      data.penaltyGraceDays = dto.penaltyGraceDays;
    if (dto.penaltyMaxPercent !== undefined)
      data.penaltyMaxPercent = dto.penaltyMaxPercent;
    if (dto.bookingDefaultDays !== undefined)
      data.bookingDefaultDays = dto.bookingDefaultDays;

    await this.prisma.projectCrmSettings.update({
      where: { projectId },
      data,
    });
    return this.view(projectId);
  }

  /**
   * Выдаёт следующий свободный номер договора внутри транзакции.
   * Счётчик увеличивается атомарно; номера, уже занятые (например, введённые вручную), пропускаются.
   */
  async allocateContractNumber(tx: Tx, projectId: number): Promise<string> {
    const settings = await this.get(projectId, tx);
    const prefix = await this.effectivePrefix(projectId, settings, tx);
    for (let i = 0; i < 1000; i++) {
      const updated = await tx.projectCrmSettings.update({
        where: { projectId },
        data: { contractNumberNext: { increment: 1 } },
        select: { contractNumberNext: true, contractNumberPad: true },
      });
      const n = updated.contractNumberNext - 1;
      const number = formatContractNumber(prefix, n, updated.contractNumberPad);
      const taken = await tx.contract.findFirst({
        where: { projectId, number },
        select: { id: true },
      });
      if (!taken) return number;
    }
    throw new BadRequestException(
      'Не удалось подобрать свободный номер договора',
    );
  }

  /** Номер, введённый вручную: проверяем уникальность и сдвигаем счётчик, если номер в нашем формате. */
  async reserveManualNumber(
    tx: Tx,
    projectId: number,
    raw: string,
    excludeContractId?: number,
  ): Promise<string> {
    const number = raw.trim();
    if (!number) throw new BadRequestException('Пустой номер договора');
    const taken = await tx.contract.findFirst({
      where: {
        projectId,
        number,
        ...(excludeContractId ? { id: { not: excludeContractId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw new BadRequestException(`Договор №${number} уже есть в проекте`);
    }
    const settings = await this.get(projectId, tx);
    const prefix = await this.effectivePrefix(projectId, settings, tx);
    const seq = parseContractSequence(number, prefix);
    if (seq !== null && seq >= settings.contractNumberNext) {
      await tx.projectCrmSettings.update({
        where: { projectId },
        data: { contractNumberNext: seq + 1 },
      });
    }
    return number;
  }

  /** Условия пени: договор переопределяет настройки проекта. */
  async penaltyTerms(
    projectId: number,
    contract?: {
      penaltyRatePerDay: Prisma.Decimal | null;
      penaltyGraceDays: number | null;
      penaltyMaxPercent: Prisma.Decimal | null;
    },
  ): Promise<PenaltyTerms> {
    const s = await this.get(projectId);
    return {
      ratePerDay: contract?.penaltyRatePerDay ?? s.penaltyRatePerDay,
      graceDays: contract?.penaltyGraceDays ?? s.penaltyGraceDays,
      maxPercent: contract?.penaltyMaxPercent ?? s.penaltyMaxPercent,
    };
  }

  private async effectivePrefix(
    projectId: number,
    settings: ProjectCrmSettings,
    tx: Tx = this.prisma,
  ): Promise<string> {
    if (settings.contractNumberPrefix) return settings.contractNumberPrefix;
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { name: true },
    });
    return defaultContractPrefix(project?.name);
  }

  private async nextFromExisting(
    tx: Tx,
    projectId: number,
    prefix: string,
  ): Promise<number> {
    const contracts = await tx.contract.findMany({
      where: { projectId },
      select: { number: true },
    });
    let max = 0;
    for (const c of contracts) {
      const n = parseContractSequence(c.number, prefix);
      if (n !== null && n > max) max = n;
    }
    return Math.max(max, contracts.length) + 1;
  }
}
