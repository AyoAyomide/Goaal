// Close codes a room sends. Goaal reconnects after any other code.
export const CLOSE = {
  removed: 4003,
  stopped: 4004,
  left: 4005,
  replaced: 4006,
  unexpected: 1008,
} as const;
