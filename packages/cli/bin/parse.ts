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

// A member ID is 24 random characters, and can start with a dash: `goaal share remove -Vx…` would then
// read it as options. It gets a mark before the command line is read, which the command removes.
const MEMBER_MARK = 'member:';
export function markMemberId(argv: string[]): string[] {
  const remove = argv.indexOf('remove', argv.indexOf('share') + 1);
  if (!argv.includes('share') || remove < 0) return argv;
  const end = argv.indexOf('--');
  return argv.map((value, index) => index > remove && (end < 0 || index < end) && /^-[A-Za-z0-9_-]{23}$/.test(value) ? MEMBER_MARK + value : value);
}
export const unmarkMemberId = (value: string): string => value.startsWith(MEMBER_MARK) ? value.slice(MEMBER_MARK.length) : value;
