// A relay that cannot be reached makes fetch throw a TypeError ("fetch failed") on Node, an error
// with one of these codes in the Bun program, or time out.
const OFFLINE_CODES = ['ConnectionRefused', 'ECONNRESET'];
// Say that in plain words instead.
export async function reachRelay<T>(action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) {
    const { name, message, code } = error as Error & { code?: string };
    const offline = (name === 'TypeError' && message === 'fetch failed') || OFFLINE_CODES.includes(code ?? '') || name === 'TimeoutError' || name === 'AbortError';
    if (offline) throw new Error('The relay cannot be reached. Check your connection and try again.');
    throw error;
  }
}
