import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { DeveloperAuthGuard } from '../common/guards/developer-auth.guard';
import { CrmService } from './crm.service';
import {
  CrmContractsQuery,
  CrmDebtorsQuery,
  CrmPaymentsQuery,
} from './dto/crm-query.dto';

type DevRequest = Request & { developerId?: number };

/** Сквозные разделы по всем проектам застройщика. */
@ApiTags('crm')
@ApiBearerAuth()
@Controller('crm')
@UseGuards(DeveloperAuthGuard)
export class CrmController {
  constructor(private readonly service: CrmService) {}

  @Get('projects')
  @ApiOperation({ summary: 'Проекты с CRM (тариф Ultra) и права в каждом' })
  projects(@Req() req: DevRequest) {
    return this.service.projects(req.developerId);
  }

  @Get('contracts')
  @ApiOperation({ summary: 'Договоры всех проектов с итогами' })
  contracts(@Req() req: DevRequest, @Query() q: CrmContractsQuery) {
    return this.service.contracts(req.developerId, q);
  }

  @Get('payments')
  @ApiOperation({ summary: 'Платежи всех проектов (право «Приём оплат»)' })
  payments(@Req() req: DevRequest, @Query() q: CrmPaymentsQuery) {
    return this.service.payments(req.developerId, q);
  }

  @Get('debtors')
  @ApiOperation({ summary: 'Должники всех проектов (право «Финансы»)' })
  debtors(@Req() req: DevRequest, @Query() q: CrmDebtorsQuery) {
    return this.service.debtors(req.developerId, q);
  }
}
