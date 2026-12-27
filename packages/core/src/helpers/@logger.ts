// stdout belongs to MCP, so log lines go to stderr.
export const logger = {
  error: (route: string, error: unknown): void => console.error(`${route} failed:`, error),
};
