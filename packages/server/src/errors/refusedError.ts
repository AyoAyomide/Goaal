// A save Goaal refuses, with the HTTP status to answer. Its message is written for people and agents.
export default class RefusedError extends Error {
  readonly status: number;
  // For a program that must know why: see access/workspaces.ts.
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'RefusedError';
    this.status = status;
    if (code) this.code = code;
  }
}
