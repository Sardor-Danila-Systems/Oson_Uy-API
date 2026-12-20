import { ApiProperty } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { Currency, PaymentMethod } from '@prisma/client';

export class CreateContractDto {
  @IsInt()
  apartmentId: number;

  @IsInt()
  customerId: number;

  @IsOptional()
  @IsInt()
  managerId?: number;

  @IsOptional()
  @IsInt()
  brokerId?: number;

  @IsEnum(PaymentMethod)
  paymentMethod: PaymentMethod;

  @ApiProperty({
    required: false,
    description: 'Номер вручную; без него — следующий по счётчику проекта',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  number?: string;

  @ApiProperty({ required: false, enum: Currency })
  @IsOptional()
  @IsEnum(Currency)
  currency?: Currency;

  @ApiProperty({
    required: false,
    description: 'Сумов за 1 USD (для USD-договоров)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  exchangeRate?: number;

  @ApiProperty({
    required: false,
    description: 'Итоговая сумма договора в валюте договора (после скидки)',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  totalAmount?: number;

  @ApiProperty({
    required: false,
    description: 'Первоначальный взнос в валюте договора',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  firstPaymentAmount?: number;

  @ApiProperty({
    required: false,
    description: 'Скидка суммой в валюте договора',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  discountAmount?: number;

  @ApiProperty({ required: false, description: 'Цена за м² в валюте договора' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  pricePerM2?: number;

  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Пени, % в день',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(100)
  penaltyRatePerDay?: number | null;

  @ApiProperty({ required: false, nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(0)
  @Max(365)
  penaltyGraceDays?: number | null;

  @ApiProperty({
    required: false,
    nullable: true,
    description: 'Потолок пени, % от долга',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(1000)
  penaltyMaxPercent?: number | null;

  /** Устаревшее: сумма в сумах. Используйте totalAmount + currency. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  totalPriceUzs?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  discountPercent?: number;

  /** Устаревшее: взнос в сумах. Используйте firstPaymentAmount. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  firstPaymentUzs?: number;

  @IsInt()
  @Min(1)
  termMonths: number;

  /** Day of month (1-31) the client pays each installment */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  paymentDay?: number;

  @IsOptional()
  @IsString()
  contractDate?: string;

  @IsOptional()
  @IsString()
  notes?: string;
}
