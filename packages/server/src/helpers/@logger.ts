// stdout belongs to MCP, so log lines go to stderr.
export interface Logger { error(route: string, error: unknown): void }

export const logger: Logger = {
  error: (route: string, error: unknown): void => console.error(`${route} failed:`, error),
};

// With sign-in: where it went wrong, but not the message, because it can hold goal text.
export const privateLogger: Logger = {
  error(route: string, error: unknown): void {
    const { name, stack = '' } = error instanceof Error ? error : new Error();
    console.error(`${route} failed: ${name}\n${stack.split('\n').filter(line => /^\s+at /.test(line)).join('\n')}`);
  },
};
