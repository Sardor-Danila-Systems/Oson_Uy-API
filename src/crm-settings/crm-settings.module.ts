import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaService } from '../prisma.service';
import { DeveloperAuthGuard } from '../common/guards/developer-auth.guard';
import { ProjectMemberGuard } from '../common/guards/project-member.guard';
import { PermissionGuard } from '../common/guards/permission.guard';
import { CrmSettingsController } from './crm-settings.controller';
import { CrmSettingsService } from './crm-settings.service';
import { ExchangeRateService } from './exchange-rate.service';

@Module({
  imports: [AuthModule],
  controllers: [CrmSettingsController],
  providers: [
    CrmSettingsService,
    ExchangeRateService,
    PrismaService,
    DeveloperAuthGuard,
    ProjectMemberGuard,
    PermissionGuard,
  ],
  exports: [CrmSettingsService, ExchangeRateService],
})
export class CrmSettingsModule {}
