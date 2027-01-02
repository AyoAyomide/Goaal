// Small checks used by the body middleware, services and store.
import { EMAIL_PATTERN, MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../constants/index.ts';

export const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

// Normalizes user-chosen labels, removing invisible/control/formatting characters so lookalike names match.
export const nameOf = (value: unknown, most: number): string => {
  const text = textOf(value).normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/[\p{C}\p{Z}\u2800]+/gu, ' ').trim();
  return [...text].slice(0, most).join('').trim();
};

export const isEmail = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(value.trim());

export const isNewPassword = (value: unknown): value is string => typeof value === 'string' && value.length >= MIN_PASSWORD_LENGTH && value.length <= MAX_PASSWORD_LENGTH;

export const NEW_PASSWORD_RULE = `must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`;
