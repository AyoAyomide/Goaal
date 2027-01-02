// The emails about an account, when Goaal keeps the accounts itself. Firebase sends its own.
import type { ServiceConfigShape } from '../../constants/config.ts';
import { EMAIL_KIND, type EmailKind } from '../../types/_enums.ts';
import type { StoreResult } from '../../types/_interface.ts';
import { messageOf } from './message.ts';
import { deliver, SmtpError } from './smtp.ts';

const amount = (ms: number): string => {
  const minutes = Math.round(ms / 60_000);
  const [count, unit] = minutes >= 120 && minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
};

// Tokens go in the URL fragment (#) so they are never sent in HTTP requests, server logs, or Referer headers.
const linkOf = (config: ServiceConfigShape, mode: string, code: string): string =>
  `${config.appUrl}/auth/action#${new URLSearchParams({ mode, oobCode: code })}`;

export async function sendAccountEmail(config: ServiceConfigShape, kind: EmailKind, to: string, code: string): Promise<StoreResult<{ sent: boolean }>> {
  const { smtp } = config;
  if (!smtp) return { status: 503, errors: 'SMTP is not set up' };
  const message = messageOf({
    from: smtp.from,
    to,
    ...(kind === EMAIL_KIND.confirm
      ? {
          subject: 'Confirm your email for Goaal',
          intro: 'Someone signed up for Goaal with this email address. If that was you, confirm the address:',
          button: 'Confirm email',
          link: linkOf(config, 'verifyEmail', code),
          outro: `This link works once, for ${amount(config.confirmLinkMs)}. If you did not sign up, ignore this email and do not open the link.`,
        }
      : {
          subject: 'Set a new password for Goaal',
          intro: 'Someone asked for a new password for your Goaal account, or tried to sign up with your address. If that was you, set a new password:',
          button: 'Set a new password',
          link: linkOf(config, 'resetPassword', code),
          outro: `This link works once, for ${amount(config.resetLinkMs)}. If you did not ask for it, ignore this email. Nothing changes then.`,
        }),
  });
  try {
    await deliver(smtp, { to, message, hello: new URL(config.appUrl).hostname });
    return { status: 200, data: { sent: true } };
  } catch (error) {
    // Only what this service itself says: the words of a mail server can have the address in them.
    return { status: 502, errors: error instanceof SmtpError ? error.message : 'could not reach the mail server' };
  }
}
