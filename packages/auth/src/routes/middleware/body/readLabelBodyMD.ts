import type { RouteContext } from '../../../types/_interface.ts';
import { MAX_LABEL_LENGTH } from '../../../constants/index.ts';
import { textOf } from '../../../helpers/@rules.ts';

// { label? }: what the person calls a command.
export default (c: RouteContext) => {
  c.locals.label = textOf(c.body.label).slice(0, MAX_LABEL_LENGTH) || undefined;
};
