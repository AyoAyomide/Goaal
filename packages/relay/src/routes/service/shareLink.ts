import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';
import { SHARE_PAGE } from '../../constants/index.ts';

// A plain page for people who open an old share link in a browser.
export default class ShareLink {
  constructor(readonly c: RouteContext) {}

  execute(): Response {
    return Echo.Text(SHARE_PAGE);
  }
}
