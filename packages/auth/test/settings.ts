// Settings shared by all tests on Cloudflare Workers and Node.js.
export const SETTINGS = {
  AUTH_ISSUER: 'https://auth.test',
  AUTH_AUDIENCE: 'goaal',
  GOOGLE_CLIENT_ID: 'goaal.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  SMTP_HOST: 'mail.test',
  SMTP_FROM: 'Goaal <hello@goaal.test>',
  APP_URL: 'https://app.test',
  ALLOWED_ORIGINS: 'https://app.test',
  SERVER_URL: 'https://server.test',
  ACCESS_TOKEN_SECONDS: '900',
  REFRESH_TOKEN_DAYS: '7',
  CLI_SESSION_SECONDS: '300',
};
