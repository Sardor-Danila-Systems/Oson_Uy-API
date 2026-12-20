import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateIf,
} from 'class-validator';
import { Currency, CustomerPaymentType, PayMethod } from '@prisma/client';

export class AddPaymentDto {
  @ApiProperty({
    required: false,
    description:
      'Сумма в валюте платежа (currency). Вместо устаревшего amountUzs',
  })
  @ValidateIf((o: AddPaymentDto) => o.amountUzs === undefined)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  @ApiProperty({ required: false, enum: Currency, default: 'валюта договора' })
  @IsOptional()
  @IsEnum(Currency)
  currency?: Currency;

  @ApiProperty({
    required: false,
    description:
      'Курс, сумов за 1 USD. Нужен, если платёж или договор в USD; по умолчанию — курс компании или ЦБ',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  exchangeRate?: number;

  /** Устаревшее: сумма в сумах. */
  @IsOptional()
  @IsNumber()
  @Min(1)
  amountUzs?: number;

  @IsDateString()
  paidAt: string;

  @IsOptional()
  @IsEnum(CustomerPaymentType)
  type?: CustomerPaymentType;

  @ApiProperty({
    required: false,
    enum: PayMethod,
    description:
      'Касса: CASH, TERMINAL, P2P, BANK; BALANCE — списать с баланса клиента',
  })
  @IsOptional()
  @IsEnum(PayMethod)
  method?: PayMethod;

  @ApiProperty({
    required: false,
    enum: ['BALANCE', 'REJECT'],
    description:
      'Что делать с суммой сверх остатка по договору: зачислить на баланс клиента (по умолчанию) или отклонить',
  })
  @IsOptional()
  @IsIn(['BALANCE', 'REJECT'])
  overpayment?: 'BALANCE' | 'REJECT';

  @IsOptional()
  @IsString()
  comment?: string;

  @IsOptional()
  @IsString()
  receiptUrl?: string;
}

export class UpdatePaymentDto {
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount?: number;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  exchangeRate?: number;

  /** Устаревшее: сумма в сумах (для платежей в сумах). */
  @IsOptional()
  @IsNumber()
  @Min(1)
  amountUzs?: number;

  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @IsOptional()
  @IsEnum(PayMethod)
  method?: PayMethod;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  comment?: string | null;
}

export class CancelContractDto {
  /** Сумма возврата в валюте возврата (currency); устаревшее — refundUzs. */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  refund?: number;

  @IsOptional()
  @IsEnum(Currency)
  currency?: Currency;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  exchangeRate?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  refundUzs?: number;

  /** Касса возврата; BALANCE — оставить деньги на балансе клиента. */
  @IsOptional()
  @IsEnum(PayMethod)
  method?: PayMethod;

  @IsOptional()
  @IsString()
  reason?: string;
}
