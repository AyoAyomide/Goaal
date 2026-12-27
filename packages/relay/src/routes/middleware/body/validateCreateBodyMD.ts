import type { RouteContext } from '../../../types/_interface.ts';
import Echo from '../../../helpers/@response.ts';
import { PROOF } from '../../../constants/index.ts';
import { isId, isPayload, pickPayload } from '../../../helpers/@rules.ts';

// { shareId, memberId, payload, verifier }
export default (c: RouteContext) => {
  const { shareId, memberId, payload, verifier } = c.body;
  if (!isId(shareId) || !isId(memberId) || !isPayload(payload) || typeof verifier !== 'string' || !PROOF.test(verifier)) return Echo.Error(400, 'invalid share');
  Object.assign(c.locals, { shareId, memberId, payload: pickPayload(payload), verifier });
};
