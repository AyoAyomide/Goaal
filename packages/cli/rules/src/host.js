// The four browser features the shared rules use. The work is done in Rust (lib.rs).
(() => {
  const { goaalUtf8Encode: encode, goaalUtf8Decode: decode, goaalRandomBytes: randomBytes } = globalThis;
  for (const name of ['goaalUtf8Encode', 'goaalUtf8Decode', 'goaalRandomBytes']) delete globalThis[name];

  globalThis.TextEncoder = class TextEncoder {
    encode(text = '') { return encode(String(text)); }
  };
  globalThis.TextDecoder = class TextDecoder {
    #fatal;
    #ignoreBOM;
    constructor(label = 'utf-8', { fatal = false, ignoreBOM = false } = {}) {
      if (!/^utf-?8$/i.test(label)) throw new RangeError(`Goaal only decodes UTF-8, not ${label}.`);
      this.#fatal = fatal;
      this.#ignoreBOM = ignoreBOM;
    }
    decode(bytes = new Uint8Array()) { return decode(bytes, this.#fatal, this.#ignoreBOM); }
  };
  globalThis.crypto = {
    randomUUID() {
      const bytes = randomBytes(16);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = bytes.map(byte => byte.toString(16).padStart(2, '0')).join('');
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    },
  };
})();
