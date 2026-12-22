import { stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';

// A whole number from min to max, or the given error message.
export function wholeNumber(value: string, min: number, max: number, message: string): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < min || number > max) throw new Error(message);
  return number;
}

// Stats a file the user named, with plain errors for a missing path or a folder.
export async function userFile(file: string): Promise<Stats> {
  let info: Stats;
  try { info = await stat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`File not found: ${file}`);
    throw error;
  }
  if (info.isDirectory()) throw new Error(`${file} is a folder, not a file.`);
  return info;
}
