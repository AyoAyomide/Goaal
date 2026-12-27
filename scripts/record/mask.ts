// Replaces what differs between two runs (random IDs, times, folders, ports) with fixed names, so
// that recordings can be compared. The same ID gets the same name in the whole scenario, so a
// recording still shows which answers belong together.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const PATTERNS: [string, RegExp][] = [
  ['uuid', UUID],
  ['rule', /(?<=\brule_)[0-9a-f]{12}\b/],
  // The last part of an agent ID, such as claude:max:1a2b3c4d.
  ['session', /(?<=[a-z0-9-]:[A-Za-z0-9._-]{1,40}:)[0-9a-f]{8}\b/],
  ['goal', /(?<=\bgl_)[bcdfghjkmnpqrstvwxyz]{3,5}(?=\d*\b)/],
  // `goaal pair` prints it twice.
  ['pairing code', /(?<=Pairing code: |#pair=)[A-HJ-NP-Z2-9]{8}\b/],
  // In JSON inside a text.
  ['goal', /(?<=\\*"code\\*": ?\\*")[bcdfghjkmnpqrstvwxyz]{3,5}(?=\\*")/],
];
const RANDOM = new RegExp(PATTERNS.map(([, pattern]) => `(${pattern.source})`).join('|'), 'g');
const TIME = /\b(\d{4}-\d\d-\d\d)T(\d\d)([:-])(\d\d)[:-](\d\d)([.-])(\d{3})Z/g;
const MILLISECONDS = /(?<![\w.-])1[789]\d{11}(?![\w.-])/g;

export class Mask {
  private readonly names = new Map<string, string>();
  private readonly counts = new Map<string, number>();
  private hidden: [string, string][] = [];
  private readonly started = Date.now() - 1000;

  // A value only this scenario knows is random, such as a member ID or a folder.
  hide(value: string, name: string): void {
    if (!value || this.hidden.some(([known]) => known === value)) return;
    this.hidden = [...this.hidden, [value, `<${name}>`] as [string, string]].sort((a, b) => b[0].length - a[0].length);
  }

  private name(kind: string, value: string, isNew: boolean): string {
    const known = this.names.get(value);
    if (known) return known;
    if (!isNew) return `<${kind}>`;
    const count = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, count);
    const name = `<${kind} ${count}>`;
    this.names.set(value, name);
    return name;
  }

  // `at` is when the step began. A time in the future keeps its distance in minutes, so a claim
  // that ends too early shows. Times from before the scenario are part of its data and stay.
  text(text: string, at: number, isNew = true): string {
    const time = (value: number, original: string): string => {
      if (!(value >= this.started && value < at + 26 * 3600_000)) return original;
      const minutes = Math.round((value - at) / 60_000);
      return minutes > 0 ? `<time +${minutes} min>` : '<time>';
    };
    for (const [value, name] of this.hidden) {
      // A port. The same digits can also be part of a random ID.
      text = /^\d+$/.test(value) ? text.replace(new RegExp(`(?<![0-9a-f])${value}(?![0-9a-f])`, 'g'), name) : text.replaceAll(value, name);
    }
    return text
      .replace(TIME, (found, day: string, h: string, _a, m: string, s: string, _b, ms: string) => time(Date.parse(`${day}T${h}:${m}:${s}.${ms}Z`), found))
      .replace(MILLISECONDS, found => time(Number(found), found))
      .replace(RANDOM, (...found) => this.name(PATTERNS[found.slice(1, PATTERNS.length + 1).findIndex(part => part !== undefined)][0], found[0], isNew));
  }

  // The same for every text and number in a JSON value.
  value<T>(value: T, at: number, isNew = true, key = ''): T {
    const mask = (item: unknown): unknown => {
      if (typeof item === 'string') return key === 'code' && /^[bcdfghjkmnpqrstvwxyz]{3,5}$/.test(item) ? this.name('goal', item, isNew) : this.text(item, at, isNew);
      if (typeof item === 'number') {
        if (key === 'pid') return '<pid>';
        const text = this.text(String(item), at, isNew);
        return text === String(item) ? item : text;
      }
      if (Array.isArray(item)) return item.map(part => this.value(part, at, isNew));
      if (item && typeof item === 'object') return Object.fromEntries(Object.entries(item).map(([name, part]) => [this.text(name, at, isNew), this.value(part, at, isNew, name)]));
      return item;
    };
    return mask(value) as T;
  }
}
