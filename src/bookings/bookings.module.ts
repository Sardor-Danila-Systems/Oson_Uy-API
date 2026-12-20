import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CrmSettingsModule } from '../crm-settings/crm-settings.module';
import { PrismaService } from '../prisma.service';
import { DeveloperAuthGuard } from '../common/guards/developer-auth.guard';
import { ProjectMemberGuard } from '../common/guards/project-member.guard';
import { ProjectUltimatePlanGuard } from '../common/guards/project-ultimate-plan.guard';
import { PermissionGuard } from '../common/guards/permission.guard';
import { BookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';

@Module({
  imports: [AuthModule, CrmSettingsModule],
  controllers: [BookingsController],
  providers: [
    BookingsService,
    PrismaService,
    DeveloperAuthGuard,
    ProjectMemberGuard,
    ProjectUltimatePlanGuard,
    PermissionGuard,
  ],
})
export class BookingsModule {}
