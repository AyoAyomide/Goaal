// Where the Rust version answers differently from the recordings of 1.5.0 on purpose.
import { execFileSync } from 'node:child_process';

interface Intended { scenario: string; step: number; why: string; now: string }

const INTENDED: Intended[] = [
  { scenario: 'install', step: 37, why: 'The Rust program unpacks nothing, so there is no unpacked app to remove.', now: 'Goaal is uninstalled.' },
  { scenario: 'files', step: 27, why: '1.5.0 did not name the file, or say what to do.', now: 'broken.md is not UTF-8 text.' },
  { scenario: 'data-refused', step: 9, why: 'The chat list names the broken file, as the goal list always did, instead of a bare JSON error.', now: 'Invalid workspace file: ' },
  { scenario: 'api', step: 118, why: '1.5.0 cut the connection when a pairing request was too large. Now it says so.', now: 'Request too large.' },
];

export const isIntended = (scenario: string, step: number, answer: string | undefined): boolean =>
  INTENDED.some(known => known.scenario === scenario && known.step === step && answer?.includes(known.now));

const RECORDED_VERSION = '1.5.0';

export const versionOf = (program: string): string =>
  execFileSync(program.endsWith('.ts') ? process.execPath : program, [...(program.endsWith('.ts') ? [program] : []), '--version'], { encoding: 'utf8' }).trim();

// The answer with the version of the recordings where the program gives its own.
export const asRecorded = (answer: string | undefined, version: string): string | undefined => answer?.replaceAll(version, RECORDED_VERSION);
