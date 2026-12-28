// Another process saved the same goals first. Reading them again and doing the change once more is safe.
export default class ChangedError extends Error {
  constructor() { super('The goals were changed by another Goaal process. Read them again before saving.'); }
}
