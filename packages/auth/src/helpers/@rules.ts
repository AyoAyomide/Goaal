// Small checks used by the body middleware, the services and the store.
import type { ProviderIdentity } from '../types/_interface.ts';
import { EMAIL_PATTERN, MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../constants/index.ts';

// The text without the spaces around it. Empty when it is missing or not text.
export const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// A name that someone chose, as people see it: without characters that are invisible, or that hide or turn around other text.
// Else two names could look the same and still be different ones.
export const nameOf = (value: unknown, most: number): string => {
  const text = textOf(value).normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/[\p{C}\p{Z}\u2800]+/gu, ' ').trim();
  return [...text].slice(0, most).join('').trim();
};

export const isEmail = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(value.trim());

export const isNewPassword = (value: unknown): value is string => typeof value === 'string' && value.length >= MIN_PASSWORD_LENGTH && value.length <= MAX_PASSWORD_LENGTH;

export const NEW_PASSWORD_RULE = `must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`;

// The service that someone signs in with must say that the email is theirs. Until then they get no access, and Goaal
// stores nothing about them.
export const isConfirmed = ({ email, emailVerified }: ProviderIdentity): boolean => Boolean(email) && emailVerified === true;
