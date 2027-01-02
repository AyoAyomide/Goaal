// Fixed values and validation patterns for the auth protocol.

export const USER_ID_PREFIX = 'usr_';
export const GRANT_ID_PREFIX = 'cli_';
export const SESSION_ID_PREFIX = 'cs_';
export const WEB_SESSION_PREFIX = 'ws_';
export const REFRESH_PREFIX = 'grt_';

export const EMAIL_PATTERN = /^[^\s@\x00-\x1f\x7f<>"(),:;\\\[\]]+@[^\s@\x00-\x1f\x7f<>"(),:;\\\[\]]+\.[^\s@\x00-\x1f\x7f<>"(),:;\\\[\]]+$/;
export const GRANT_ID_PATTERN = /^cli_[A-Za-z0-9_-]{8,64}$/;
// The session, the number of the token, and the code that proves both.
export const REFRESH_PATTERN = /^grt_([A-Za-z0-9_-]{8,64})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;
export const WEB_SESSION_PATTERN = /^ws_[A-Za-z0-9_-]{8,64}$/;
export const CLI_CODE_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_LABEL_LENGTH = 80;
export const MAX_NAME_LENGTH = 80;
export const MAX_EMAIL_LENGTH = 254;

// Returned with `signInAgain: true` when a recent sign-in is required.
export const SIGN_IN_AGAIN = 'sign in again first';
