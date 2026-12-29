// Log lines hold only the route name, status and duration (or an error name): never
// addresses, headers, tokens, emails or user IDs.
type Entry = { route: string; status?: number; ms?: number; error?: string };

export const logger = {
  info: (entry: Entry): void => console.log(JSON.stringify(entry)),
  error: (entry: Entry): void => console.error(JSON.stringify(entry)),
};
