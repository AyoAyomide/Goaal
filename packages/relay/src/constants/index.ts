// Fixed values of the relay protocol.

// Share and member IDs.
export const ID = /^[A-Za-z0-9_-]{16,64}$/;
// A 32-byte value in base64url without padding: the room proof and its verifier.
export const PROOF = /^[A-Za-z0-9_-]{43}$/;
export const BASE64URL = /^[A-Za-z0-9_-]+$/;
// What a server wants to hear when a share changes: the name of one of its databases, and a random part.
export const FOLLOW_CODE = /^shard_\d{1,4}\.[A-Za-z0-9_-]{43}$/;
// Most ciphertext a member's encrypted display name may have.
export const MAX_NAME_CHARS = 480;
// The WebSocket subprotocol a client must offer.
export const SUBPROTOCOL = 'goaal-v1';
export const SHARE_PAGE = 'This is a Goaal share link.\n\n' +
  'To work on this goal, open Goaal, choose More > Join shared goal, and paste the whole link, ' +
  'including the part after #. Or run: goaal share join "<link>"\n\n' +
  'Install Goaal: npm install --global goaal\n';
