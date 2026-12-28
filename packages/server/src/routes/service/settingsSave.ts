import type { RouteContext } from '../../types/_interface.ts';
import type { OpenPreference } from '../../local/settings.ts';
import Echo from '../../helpers/@response.ts';

export default class SettingsSave {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  // The hosted address is not changeable from a web page, only from the CLI.
  async execute(): Promise<Response> {
    return Echo.Passed(await this.c.env.settings.write({ open: this.c.var.body!.open as OpenPreference }));
  }
}
