// Small checks used by the middleware and the services.
export { isSafeId } from '../shared/short-ids.ts';

export const isRevision = (value: unknown): value is number => Number.isSafeInteger(value);

// Text from a request, or '' when it is missing, not text or too long.
export const textOf = (value: unknown): string => (typeof value === 'string' && value.length <= 4096 ? value : '');
