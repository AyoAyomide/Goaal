// Counts new shares per address per hour. One small Durable Object per address, named by a
// SHA-256 hash of the address (the address itself is never stored). It keeps only the
// times of recent creates and deletes everything an hour after the last one.
import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../../types/_interface.ts';

const HOUR_MS = 60 * 60 * 1000;

export class CreateLimiter extends DurableObject<Env> {
  // Returns true and counts the create when the address is under `limit` this hour.
  async take(limit: number): Promise<boolean> {
    const now = Date.now();
    const recent = (this.ctx.storage.kv.get<number[]>('creates') ?? []).filter(at => now - at < HOUR_MS);
    if (recent.length >= limit) return false;
    recent.push(now);
    this.ctx.storage.kv.put('creates', recent);
    await this.ctx.storage.setAlarm(now + HOUR_MS);
    return true;
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
