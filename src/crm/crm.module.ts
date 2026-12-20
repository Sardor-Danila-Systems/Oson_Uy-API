import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DeveloperAuthGuard } from '../common/guards/developer-auth.guard';
import { PrismaService } from '../prisma.service';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';

@Module({
  imports: [AuthModule],
  controllers: [CrmController],
  providers: [CrmService, PrismaService, DeveloperAuthGuard],
})
export class CrmModule {}
