import { IsEmail, IsOptional, IsString, Matches, ValidateIf } from 'class-validator';

export class CheckAvailabilityDto {
  @IsOptional()
  @ValidateIf((_, value) => value !== undefined && value !== null && String(value).trim() !== '')
  @IsEmail({}, { message: 'Please provide a valid email' })
  email?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== undefined && value !== null && String(value).trim() !== '')
  @IsString({ message: 'Phone must be a string' })
  @Matches(/^\+?[1-9]\d{1,14}$/, {
    message: 'Please provide a valid international phone number (E.164 format)',
  })
  phone?: string;
}
