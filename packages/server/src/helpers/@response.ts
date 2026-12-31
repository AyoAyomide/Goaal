// Answers of the /api routes. A result is sent as it is, and an error as { error, code? }: the web app
// on goaal.app and older versions read this shape, so it differs from the relay's envelope.
export default class Echo {
  static Json(status: number, value: unknown): Response {
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  }

  static Passed(value: unknown): Response { return Echo.Json(200, value); }

  static Error(status: number, error: string, code?: string): Response { return Echo.Json(status, { error, ...(code ? { code } : {}) }); }
}
