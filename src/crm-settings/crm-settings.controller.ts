import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DeveloperAuthGuard } from '../common/guards/developer-auth.guard';
import { ProjectMemberGuard } from '../common/guards/project-member.guard';
import {
  PermissionGuard,
  RequirePermission,
} from '../common/guards/permission.guard';
import { CrmSettingsService } from './crm-settings.service';
import { ExchangeRateService } from './exchange-rate.service';
import { UpdateCrmSettingsDto } from './dto/update-crm-settings.dto';

@ApiTags('crm-settings')
@ApiBearerAuth()
@Controller('projects/:projectId/crm-settings')
@UseGuards(DeveloperAuthGuard, ProjectMemberGuard, PermissionGuard)
export class CrmSettingsController {
  constructor(
    private readonly service: CrmSettingsService,
    private readonly rates: ExchangeRateService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Настройки учёта продаж проекта' })
  get(@Param('projectId', ParseIntPipe) projectId: number) {
    return this.service.view(projectId);
  }

  @Patch()
  @RequirePermission('finance')
  @ApiOperation({
    summary: 'Изменить нумерацию договоров, валюту, пени, срок брони',
  })
  update(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() dto: UpdateCrmSettingsDto,
  ) {
    return this.service.update(projectId, dto);
  }

  @Get('usd-rate')
  @ApiOperation({ summary: 'Курс USD ЦБ Узбекистана на дату (YYYY-MM-DD)' })
  async usdRate(@Query('date') date?: string) {
    return (
      (await this.rates.usd(date)) ?? {
        date: date ?? null,
        rate: null,
        source: null,
      }
    );
  }
}
