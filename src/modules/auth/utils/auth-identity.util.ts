export const EMAIL_ALREADY_REGISTERED =
  'This email address is already registered.';
export const PHONE_ALREADY_REGISTERED =
  'This phone number is already registered.';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Normalize phone numbers to a consistent E.164-like form:
 * trim, strip formatting characters, keep a single leading +.
 */
export function normalizePhone(phone: string): string {
  const trimmed = phone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^\d]/g, '');
  if (!digits) {
    return trimmed;
  }
  return hasPlus || trimmed.startsWith('00')
    ? `+${digits.replace(/^00/, '')}`
    : `+${digits}`;
}

export type DuplicateFieldErrors = {
  email?: string;
  phone?: string;
};

export function buildDuplicateErrors(params: {
  emailExists: boolean;
  phoneExists: boolean;
}): DuplicateFieldErrors {
  const errors: DuplicateFieldErrors = {};
  if (params.emailExists) {
    errors.email = EMAIL_ALREADY_REGISTERED;
  }
  if (params.phoneExists) {
    errors.phone = PHONE_ALREADY_REGISTERED;
  }
  return errors;
}
