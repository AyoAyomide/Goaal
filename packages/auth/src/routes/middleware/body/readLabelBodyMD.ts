import type { RouteContext } from '../../../types/_interface.ts';
import { MAX_LABEL_LENGTH } from '../../../constants/index.ts';
import { nameOf } from '../../../helpers/@rules.ts';

// { label? }: what the person calls a command. What the command may do goes with this name: see deviceOf.
export default (c: RouteContext) => {
  c.locals.label = nameOf(c.body.label, MAX_LABEL_LENGTH) || undefined;
};
