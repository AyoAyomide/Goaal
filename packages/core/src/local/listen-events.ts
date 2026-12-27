import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { previewStatus } from './preview.ts';
import type { JsonEvent } from './json-events.ts';

export async function listenEvents({ directory, once: single = false }: { directory?: string; once?: boolean } = {}): Promise<void> {
  let status = await previewStatus({ directory });
  if (!status.running) throw new Error('Goaal is not running. Start it with goaal first.');
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  let cursor: string | undefined;
  let waiting = false;
  try {
    while (!controller.signal.aborted) {
      try {
        if (!status.running) throw new Error('Goaal is not running.');
        const response = await fetch(`${status.url}/api/events`, {
          headers: cursor ? { 'Last-Event-ID': cursor } : {}, signal: controller.signal,
        });
        if (!response.ok || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
          await response.body?.cancel();
          throw new Error('Event stream unavailable. Restart Goaal to load the latest server.');
        }
        waiting = false;
        const decoder = new TextDecoder();
        let buffer = '';
        // An ok text/event-stream response always has a body.
        for await (const chunk of response.body!) {
          buffer += decoder.decode(chunk, { stream: true });
          let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            if (!data) continue;
            // Sent by this package's own server (json-events.ts).
            const event: JsonEvent = JSON.parse(data);
            if (!process.stdout.write(JSON.stringify(event) + '\n')) await once(process.stdout, 'drain', { signal: controller.signal });
            cursor = event.id;
            if (single && event.type === 'tick') return;
          }
        }
      } catch (error) {
        if (controller.signal.aborted) break;
        if (!waiting) console.error(`${(error as Error).message} Waiting to reconnect…`);
        waiting = true;
      }
      await delay(1000, undefined, { signal: controller.signal });
      status = await previewStatus({ directory });
    }
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    controller.abort();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
