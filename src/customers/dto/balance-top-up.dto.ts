import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import { Currency } from '@prisma/client';

/** Аванс на баланс клиента без привязки к договору. */
export class BalanceTopUpDto {
  @ApiProperty({ description: 'Сумма в валюте currency' })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount: number;

  @ApiProperty({ enum: Currency })
  @IsEnum(Currency)
  currency: Currency;

  @ApiProperty({ required: false, description: 'Сумов за 1 USD (для USD)' })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  exchangeRate?: number;

  @ApiProperty({ enum: ['CASH', 'TERMINAL', 'P2P', 'BANK'] })
  @IsIn(['CASH', 'TERMINAL', 'P2P', 'BANK'])
  method: 'CASH' | 'TERMINAL' | 'P2P' | 'BANK';

  @IsDateString()
  paidAt: string;

  @IsOptional()
  @IsString()
  comment?: string;
}
