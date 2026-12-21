// Every answer uses the envelope all Goaal relays share: { code, data, success }.
import type { JsonValue, RoomResult } from '../types/_interface.ts';

type Data = { [key: string]: JsonValue };

export default class Echo {
  static Passed(data: Data = {}): Response {
    return Echo.Json(200, JSON.stringify({ code: 200, data, success: true }));
  }

  static Error(status: number, errors?: string, data: Data = {}): Response {
    const message = status === 429 ? 'too many requests' : 'unable to perform operation';
    return Echo.Json(status, JSON.stringify({ code: status, data: { message, errors, ...data }, success: false }));
  }

  // Passes a room's answer on as it is.
  static Result(result: RoomResult): Response {
    return result.status === 200 ? Echo.Passed(result.data) : Echo.Error(result.status, result.errors, result.data);
  }

  // A JSON body that is already text, such as a stored goal passed through unparsed.
  static Json(status: number, text: string): Response {
    return new Response(text, {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }

  static Text(text: string): Response {
    return new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' } });
  }
}
