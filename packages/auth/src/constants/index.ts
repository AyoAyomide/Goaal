// Fixed values and validation patterns for the auth protocol.

export const USER_ID_PREFIX = 'usr_';
export const GRANT_ID_PREFIX = 'cli_';
export const SESSION_ID_PREFIX = 'cs_';
export const REFRESH_PREFIX = 'grt_';

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const GRANT_ID_PATTERN = /^cli_[A-Za-z0-9_-]{8,64}$/;
export const CLI_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_LABEL_LENGTH = 80;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_CLI_GRANTS = 32;
