import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
} from 'class-validator';

export class CreateBookingDto {
  @Type(() => Number)
  @IsInt()
  apartmentId: number;

  @Type(() => Number)
  @IsInt()
  customerId: number;

  @ApiProperty({
    required: false,
    description: 'Срок в днях; по умолчанию — из настроек проекта',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

export class ExtendBookingDto {
  @ApiProperty({ description: 'На сколько дней продлить' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  days: number;
}

export class ReleaseBookingDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class ListBookingsQuery {
  @ApiProperty({
    required: false,
    enum: ['ACTIVE', 'HISTORY', 'ALL'],
    description:
      'ACTIVE (по умолчанию) — действующие; HISTORY — снятые и оформленные',
  })
  @IsOptional()
  @IsIn(['ACTIVE', 'HISTORY', 'ALL'])
  status?: 'ACTIVE' | 'HISTORY' | 'ALL';
}
