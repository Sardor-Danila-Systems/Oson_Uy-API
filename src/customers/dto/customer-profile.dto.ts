import { ApiProperty } from '@nestjs/swagger';
import { CustomerType } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';

/**
 * Карточка покупателя: физ. лицо (паспорт) или юр. лицо (реквизиты).
 * Все поля необязательны; null очищает значение.
 */
export class CustomerProfileDto {
  @ApiProperty({ required: false, enum: CustomerType })
  @IsOptional()
  @IsEnum(CustomerType)
  type?: CustomerType;

  @ApiProperty({
    required: false,
    type: [String],
    description: 'Дополнительные телефоны',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MinLength(5, { each: true })
  extraPhones?: string[];

  // ── Физ. лицо ──────────────────────────────────────────────────────────────

  @ApiProperty({ required: false, nullable: true, example: 'AD' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(10)
  passportSeries?: string | null;

  @ApiProperty({ required: false, nullable: true, example: '1234567' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  passportNumber?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  passportIssuedBy?: string | null;

  @ApiProperty({ required: false, nullable: true, example: '2020-05-14' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  passportIssuedAt?: string | null;

  @ApiProperty({ required: false, nullable: true, example: '2030-05-13' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  passportExpiresAt?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  birthDate?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    description: 'ПИНФЛ, 14 цифр',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  pinfl?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  address?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(100)
  city?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(100)
  region?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  email?: string | null;

  // ── Юр. лицо ───────────────────────────────────────────────────────────────

  @ApiProperty({ required: false, nullable: true, description: 'ИНН (СТИР)' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(20)
  inn?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  directorName?: string | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(200)
  bankName?: string | null;

  @ApiProperty({ required: false, nullable: true, description: 'МФО банка' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(10)
  bankMfo?: string | null;

  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Расчётный счёт',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(30)
  bankAccount?: string | null;
}
