// Every answer uses the same envelope as packages/relay: { code, data, success }.
import type { StoreResult } from '../types/_interface.ts';

export default class Echo {
  static Passed(data: Record<string, unknown> = {}): Response {
    return Echo.Json(200, JSON.stringify({ code: 200, data, success: true }));
  }

  static Error(status: number, errors?: string, data: Record<string, unknown> = {}): Response {
    const message = status === 429 ? 'too many requests' : 'unable to perform operation';
    return Echo.Json(status, JSON.stringify({ code: status, data: { message, errors, ...data }, success: false }));
  }

  static Result<T extends Record<string, unknown>>(result: StoreResult<T>): Response {
    return result.status === 200
      ? Echo.Passed(result.data ?? {})
      : Echo.Error(result.status, result.errors, (result.data as Record<string, unknown>) ?? {});
  }

  static Json(status: number, text: string, cacheControl = 'no-store'): Response {
    return new Response(text, {
      status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }
}
