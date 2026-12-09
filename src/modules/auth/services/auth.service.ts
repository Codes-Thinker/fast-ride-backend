import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  NotFoundException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import ms from 'ms';
import { User } from '../../user/entities/user.entity';
import { SignupDto } from '../dto/signup.dto';
import { LoginDto } from '../dto/login.dto';
import { CheckAvailabilityDto } from '../dto/check-availability.dto';
import { VerifyOtpDto } from '../dto/verify-otp.dto';
import { ChangePasswordDto } from '../dto/change-password.dto';
import { ForgotPasswordDto } from '../dto/forgot-password.dto';
import { VerifyForgotPasswordOtpDto } from '../dto/verify-forgot-password-otp.dto';
import { ResetPasswordDto } from '../dto/reset-password.dto';
import { RefreshTokenDto } from '../dto/refresh-token.dto';
import * as crypto from 'crypto';
import { EmailService } from './email.service';
import {
  buildDuplicateErrors,
  DuplicateFieldErrors,
  normalizeEmail,
  normalizePhone,
} from '../utils/auth-identity.util';

const REFRESH_TOKEN_EXPIRES_IN = process.env.JWT_REFRESH_EXPIRES_IN || '30d';
const REFRESH_TOKEN_SECRET =
  process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET || 'your-refresh-secret-key';

@Injectable()
export class AuthService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly emailService: EmailService,
  ) {}

  private generateOTP(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  private async findUserByEmail(email: string): Promise<User | null> {
    const normalized = normalizeEmail(email);
    return this.userRepository
      .createQueryBuilder('user')
      .where('LOWER(user.email) = :email', { email: normalized })
      .getOne();
  }

  private async findUserByPhone(phone: string): Promise<User | null> {
    const normalized = normalizePhone(phone);
    const withoutPlus = normalized.replace(/^\+/, '');
    return this.userRepository.findOne({
      where: [{ phone: normalized }, { phone: withoutPlus }, { phone: phone.trim() }],
    });
  }

  private throwDuplicateUserData(errors: DuplicateFieldErrors): never {
    throw new HttpException(
      {
        success: false,
        code: 'DUPLICATE_USER_DATA',
        message: 'Registration details already exist.',
        errors,
      },
      HttpStatus.CONFLICT,
    );
  }

  private isUniqueConstraintError(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) {
      return false;
    }
    const driverError = error.driverError as { code?: string } | undefined;
    return driverError?.code === '23505';
  }

  private async issueTokens(user: User) {
    const payload = { id: user.id, email: user.email };

    const accessToken = this.jwtService.sign(payload);
    const refreshToken = this.jwtService.sign(
      { ...payload, jti: crypto.randomUUID() },
      { secret: REFRESH_TOKEN_SECRET, expiresIn: REFRESH_TOKEN_EXPIRES_IN as ms.StringValue },
    );

    user.refresh_token = await bcrypt.hash(refreshToken, 10);
    user.refresh_token_expires_at = new Date(
      Date.now() + ms(REFRESH_TOKEN_EXPIRES_IN as ms.StringValue),
    );
    await this.userRepository.save(user);

    return { accessToken, refreshToken };
  }

  async checkAvailability(dto: CheckAvailabilityDto) {
    const hasEmail = typeof dto.email === 'string' && dto.email.trim() !== '';
    const hasPhone = typeof dto.phone === 'string' && dto.phone.trim() !== '';

    if (!hasEmail && !hasPhone) {
      throw new BadRequestException('Provide at least an email or phone number to check');
    }

    const email = hasEmail ? normalizeEmail(dto.email!) : null;
    const phone = hasPhone ? normalizePhone(dto.phone!) : null;

    const [emailUser, phoneUser] = await Promise.all([
      email ? this.findUserByEmail(email) : Promise.resolve(null),
      phone ? this.findUserByPhone(phone) : Promise.resolve(null),
    ]);

    const emailAvailable = email ? !emailUser : true;
    const phoneAvailable = phone ? !phoneUser : true;
    const errors = buildDuplicateErrors({
      emailExists: !!email && !emailAvailable,
      phoneExists: !!phone && !phoneAvailable,
    });

    return {
      success: true,
      data: {
        email_available: emailAvailable,
        phone_available: phoneAvailable,
      },
      ...(Object.keys(errors).length > 0 ? { errors } : {}),
    };
  }

  async signup(signupDto: SignupDto) {
    const name = signupDto.name.trim();
    const gender = signupDto.gender;
    const password = signupDto.password;
    const email = normalizeEmail(signupDto.email);
    const phone = normalizePhone(signupDto.phone);

    const [emailUser, phoneUser] = await Promise.all([
      this.findUserByEmail(email),
      this.findUserByPhone(phone),
    ]);

    const duplicateErrors = buildDuplicateErrors({
      emailExists: !!emailUser,
      phoneExists: !!phoneUser,
    });

    if (Object.keys(duplicateErrors).length > 0) {
      this.throwDuplicateUserData(duplicateErrors);
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const otp = this.generateOTP();
    const otp_expires_at = new Date(Date.now() + 10 * 60 * 1000);

    const user = this.userRepository.create({
      name,
      email,
      phone,
      password: hashedPassword,
      gender,
      otp,
      otp_expires_at,
      is_email_verified: false,
      is_active: true,
    });

    try {
      await this.userRepository.save(user);
    } catch (error) {
      if (this.isUniqueConstraintError(error)) {
        const [emailAgain, phoneAgain] = await Promise.all([
          this.findUserByEmail(email),
          this.findUserByPhone(phone),
        ]);
        const raceErrors = buildDuplicateErrors({
          emailExists: !!emailAgain,
          phoneExists: !!phoneAgain,
        });
        if (Object.keys(raceErrors).length > 0) {
          this.throwDuplicateUserData(raceErrors);
        }
      }
      throw error;
    }

    await this.emailService.sendOtpEmail(email, otp, name);

    return {
      message: 'User registered successfully. Please verify your email with the OTP sent.',
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
    };
  }

  async verifyOtp(verifyOtpDto: VerifyOtpDto) {
    const { otp } = verifyOtpDto;
    const email = normalizeEmail(verifyOtpDto.email);

    const user = await this.findUserByEmail(email);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (user.is_email_verified) {
      throw new BadRequestException('Email already verified');
    }

    if (user.otp !== otp) {
      throw new BadRequestException('Invalid OTP');
    }

    if (new Date() > user.otp_expires_at) {
      throw new BadRequestException('OTP has expired');
    }

    user.is_email_verified = true;
    user.otp = null as unknown as string;
    user.otp_expires_at = null as unknown as Date;

    await this.userRepository.save(user);

    const { accessToken, refreshToken } = await this.issueTokens(user);

    return {
      message: 'Email verified successfully',
      token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
      },
    };
  }

  async resendOtp(email: string) {
    const user = await this.findUserByEmail(email);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (user.is_email_verified) {
      throw new BadRequestException('Email already verified');
    }

    const otp = this.generateOTP();
    const otp_expires_at = new Date(Date.now() + 10 * 60 * 1000);

    user.otp = otp;
    user.otp_expires_at = otp_expires_at;

    await this.userRepository.save(user);
    await this.emailService.sendOtpEmail(normalizeEmail(email), otp, user.name);

    return {
      message: 'OTP resent successfully',
    };
  }

  async login(loginDto: LoginDto) {
    const email = normalizeEmail(loginDto.email);
    const { password } = loginDto;

    const user = await this.findUserByEmail(email);

    // Security policy: do not reveal whether the email is registered.
    // Never return duplicate-registration errors from login.
    if (!user) {
      throw new UnauthorizedException({
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    if (!user.is_email_verified) {
      throw new BadRequestException({
        success: false,
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Please verify your email before logging in',
      });
    }

    if (!user.is_active) {
      throw new BadRequestException({
        success: false,
        code: 'ACCOUNT_DEACTIVATED',
        message: 'Your account has been deactivated',
      });
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException({
        success: false,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password',
      });
    }

    const { accessToken, refreshToken } = await this.issueTokens(user);

    return {
      message: 'Logged in successfully',
      token: accessToken,
      refresh_token: refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        profile_picture_url: user.profile_picture_url,
        is_admin: user.is_admin,
        is_driver: user.is_driver,
        is_active: user.is_active,
        gender: user.gender,
      },
    };
  }

  async changePassword(userId: string, changePasswordDto: ChangePasswordDto) {
    const { old_password, new_password, confirm_password } = changePasswordDto;

    if (new_password !== confirm_password) {
      throw new BadRequestException('Passwords do not match');
    }

    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const isOldPasswordValid = await bcrypt.compare(old_password, user.password);

    if (!isOldPasswordValid) {
      throw new BadRequestException('Old password is incorrect');
    }

    const hashedPassword = await bcrypt.hash(new_password, 10);

    user.password = hashedPassword;
    await this.userRepository.save(user);

    return {
      message: 'Password changed successfully',
    };
  }

  async forgotPassword(forgotDto: ForgotPasswordDto) {
    const email = normalizeEmail(forgotDto.email);

    const user = await this.findUserByEmail(email);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const otp = this.generateOTP();
    const expires = new Date(Date.now() + 10 * 60 * 1000);

    user.reset_password_token = otp;
    user.reset_password_expires_at = expires;

    await this.userRepository.save(user);
    await this.emailService.sendPasswordResetOtpEmail(email, otp, user.name);

    return {
      message: 'OTP sent to your email',
    };
  }

  async verifyForgotPasswordOtp(dto: VerifyForgotPasswordOtpDto) {
    const { otp } = dto;
    const email = normalizeEmail(dto.email);

    const user = await this.findUserByEmail(email);

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.reset_password_token || user.reset_password_token !== otp) {
      throw new BadRequestException('Invalid OTP');
    }

    if (!user.reset_password_expires_at || new Date() > user.reset_password_expires_at) {
      throw new BadRequestException('OTP has expired');
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 15 * 60 * 1000);

    user.reset_password_token = resetToken;
    user.reset_password_expires_at = expires;

    await this.userRepository.save(user);

    return {
      message: 'OTP verified',
      resetToken,
    };
  }

  async resetPassword(resetDto: ResetPasswordDto) {
    const { token, new_password, confirm_password } = resetDto;

    if (new_password !== confirm_password) {
      throw new BadRequestException('Passwords do not match');
    }

    const user = await this.userRepository.findOne({ where: { reset_password_token: token } });

    if (!user) {
      throw new NotFoundException('Invalid or expired token');
    }

    if (!user.reset_password_expires_at || new Date() > user.reset_password_expires_at) {
      throw new BadRequestException('Reset token has expired');
    }

    const hashedPassword = await bcrypt.hash(new_password, 10);

    user.password = hashedPassword;
    user.reset_password_token = null as unknown as string;
    user.reset_password_expires_at = null as unknown as Date;

    await this.userRepository.save(user);

    return {
      message: 'Password has been reset successfully',
    };
  }

  async refreshToken(refreshTokenDto: RefreshTokenDto) {
    const { refresh_token } = refreshTokenDto;

    let payload: { id: string };
    try {
      payload = await this.jwtService.verifyAsync(refresh_token, {
        secret: REFRESH_TOKEN_SECRET,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const user = await this.userRepository.findOne({ where: { id: payload.id } });

    if (!user || !user.refresh_token || !user.refresh_token_expires_at) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (new Date() > user.refresh_token_expires_at) {
      throw new UnauthorizedException('Refresh token has expired');
    }

    const isTokenValid = await bcrypt.compare(refresh_token, user.refresh_token);

    if (!isTokenValid) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    const { accessToken, refreshToken: newRefreshToken } = await this.issueTokens(user);

    return {
      message: 'Token refreshed successfully',
      token: accessToken,
      refresh_token: newRefreshToken,
    };
  }

  async logout(userId: string) {
    await this.userRepository.update(userId, {
      refresh_token: null,
      refresh_token_expires_at: null,
    });

    return {
      message: 'Logged out successfully',
    };
  }

  async getUserById(userId: string) {
    const user = await this.userRepository.findOne({ where: { id: userId } });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      bio: user.bio,
      address: user.address,
      city: user.city,
      state: user.state,
      postal_code: user.postal_code,
      country: user.country,
      profile_picture_url: user.profile_picture_url,
      is_email_verified: user.is_email_verified,
      is_active: user.is_active,
      is_admin: user.is_admin,
      is_driver: user.is_driver,
      gender: user.gender,
      created_at: user.created_at,
    };
  }
}
