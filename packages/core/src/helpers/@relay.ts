// A relay that cannot be reached makes fetch throw a TypeError ("fetch failed") or time out.
// Say that in plain words instead.
export async function reachRelay<T>(action: () => Promise<T>): Promise<T> {
  try { return await action(); }
  catch (error) {
    const { name, message } = error as Error;
    const offline = (name === 'TypeError' && message === 'fetch failed') || name === 'TimeoutError' || name === 'AbortError';
    if (offline) throw new Error('The relay cannot be reached. Check your connection and try again.');
    throw error;
  }
}
