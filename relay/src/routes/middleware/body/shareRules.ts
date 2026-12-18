// Shared validation rules for share request bodies. IDs and payload parts are base64url.
const id = ["required", "string", "regex:/^[A-Za-z0-9_-]{16,64}$/"];

export const shareIdRule = { shareId: id };
export const memberIdRule = { memberId: id };
export const payloadRules = {
    payload: "required",
    "payload.iv": ["required", "string", "regex:/^[A-Za-z0-9_-]{16}$/"],
    "payload.data": ["required", "string", "regex:/^[A-Za-z0-9_-]+$/"],
};
