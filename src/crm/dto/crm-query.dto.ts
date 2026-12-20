import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import {
  ContractStatus,
  Currency,
  CustomerPaymentType,
  PayMethod,
} from '@prisma/client';

const toBool = ({ value }: { value: unknown }) =>
  value === true || value === 'true' || value === '1';

class CrmBaseQuery {
  @ApiProperty({ required: false, description: 'Только один проект' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  projectId?: number;

  @ApiProperty({
    required: false,
    description: 'Поиск: номер договора, клиент, телефон, квартира',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsEnum(Currency)
  currency?: Currency;
}

class Paged extends CrmBaseQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  limit?: number;
}

export class CrmContractsQuery extends Paged {
  @IsOptional()
  @IsEnum(ContractStatus)
  status?: ContractStatus;

  @ApiProperty({ required: false, description: 'Только с просрочкой' })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  overdue?: boolean;

  @ApiProperty({ required: false, description: 'Дата договора с (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiProperty({
    required: false,
    description: 'Дата договора по (YYYY-MM-DD)',
  })
  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsIn(['date', 'overdue', 'remaining'])
  sort?: 'date' | 'overdue' | 'remaining';
}

export class CrmPaymentsQuery extends Paged {
  @ApiProperty({ required: false, description: 'Дата оплаты с (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiProperty({ required: false, description: 'Дата оплаты по (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @IsOptional()
  @IsEnum(PayMethod)
  method?: PayMethod;

  @IsOptional()
  @IsEnum(CustomerPaymentType)
  type?: CustomerPaymentType;
}

export class CrmDebtorsQuery extends CrmBaseQuery {
  @ApiProperty({ required: false, description: 'Просрочка не меньше N дней' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minDays?: number;
}
