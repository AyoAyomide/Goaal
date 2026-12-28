// A save Goaal refuses, with the HTTP status to answer. Its message is written for people and agents.
export default class RefusedError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'RefusedError';
    this.status = status;
  }
}
