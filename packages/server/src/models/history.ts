// Moves earlier versions of goals from a shard to files, in the background. They take the most space and are
// rarely opened, and files are cheaper. A save never waits for this, and a version that is removed before its turn
// never needs a file.
//
// A version leaves the database only after its file is written. So nothing is lost when this stops anywhere, and the
// next run goes on.
import type { HistoryTables } from './sqlite/history-tables.ts';
import { historyKey } from './workspace-files.ts';
import type { FileContents } from './workspace-files.ts';

// On Cloudflare, one run can only ask R2 a limited number of times.
const AT_ONCE = 100;

export interface History {
  // True: there is more to do. When something fails, it still does the rest, and then throws.
  store(): Promise<boolean>;
  // Waits for the file that is being written now, if there is one.
  settled(): Promise<void>;
}

// `oldestBackup`: when the oldest copy of this database was made. It may still name files that were removed later.
export function createHistory(tables: HistoryTables, contents: FileContents, oldestBackup: () => Promise<number> = async () => Infinity): History {
  let step: Promise<void> = Promise.resolve();
  let running: Promise<boolean> | undefined;

  async function run(): Promise<boolean> {
    const errors: unknown[] = [];
    const attempt = async (action: () => Promise<void>): Promise<void> => {
      step = action().catch(error => { errors.push(error); });
      await step;
    };
    const waiting = tables.waiting(AT_ONCE);
    for (const version of waiting) {
      await attempt(async () => {
        const goal = tables.begin(version);
        if (!goal) return;
        await contents.put(historyKey(version.workspaceId, version.file), goal);
        tables.finish(version);
      });
    }
    const unused = tables.unused(Math.min(Date.now(), await oldestBackup()), AT_ONCE);
    for (const file of unused) {
      await attempt(async () => {
        await contents.delete(historyKey(file.workspaceId, file.file));
        tables.remove(file);
      });
    }
    if (errors.length) throw errors[0];
    return waiting.length === AT_ONCE || unused.length === AT_ONCE;
  }

  return {
    store: () => running ??= run().finally(() => { running = undefined; }),
    settled: () => step,
  };
}
