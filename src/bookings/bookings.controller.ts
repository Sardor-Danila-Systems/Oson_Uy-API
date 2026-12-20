import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { DeveloperAuthGuard } from '../common/guards/developer-auth.guard';
import { ProjectMemberGuard } from '../common/guards/project-member.guard';
import { ProjectUltimatePlanGuard } from '../common/guards/project-ultimate-plan.guard';
import {
  PermissionGuard,
  RequirePermission,
} from '../common/guards/permission.guard';
import { BookingsService } from './bookings.service';
import {
  CreateBookingDto,
  ExtendBookingDto,
  ListBookingsQuery,
  ReleaseBookingDto,
} from './dto/booking.dto';

type AuthedRequest = Request & { developerId: number };

@ApiTags('bookings')
@ApiBearerAuth()
@Controller('projects/:projectId/bookings')
@UseGuards(
  DeveloperAuthGuard,
  ProjectMemberGuard,
  ProjectUltimatePlanGuard,
  PermissionGuard,
)
@RequirePermission('chessboard')
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  @Get()
  @ApiOperation({ summary: 'Брони проекта (действующие или история)' })
  list(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query() query: ListBookingsQuery,
  ) {
    return this.bookings.list(projectId, query);
  }

  @Post()
  @ApiOperation({ summary: 'Забронировать квартиру за клиентом на N дней' })
  create(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() dto: CreateBookingDto,
    @Req() req: AuthedRequest,
  ) {
    return this.bookings.create(projectId, req.developerId, dto);
  }

  @Patch(':bookingId')
  @ApiOperation({ summary: 'Продлить бронь' })
  extend(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('bookingId', ParseIntPipe) bookingId: number,
    @Body() dto: ExtendBookingDto,
    @Req() req: AuthedRequest,
  ) {
    return this.bookings.extend(projectId, bookingId, req.developerId, dto);
  }

  @Post(':bookingId/release')
  @ApiOperation({ summary: 'Снять бронь и вернуть квартиру в продажу' })
  release(
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('bookingId', ParseIntPipe) bookingId: number,
    @Body() dto: ReleaseBookingDto,
    @Req() req: AuthedRequest,
  ) {
    return this.bookings.release(projectId, bookingId, req.developerId, dto);
  }
}
