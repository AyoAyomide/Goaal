import type { GoalEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class AttachmentSave {
  readonly c: RouteContext<GoalEnv>;
  constructor(c: RouteContext<GoalEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    const bytes = this.c.var.bytes!;
    return Echo.Passed({ sha256: await this.c.env.repository.attachments.save(bytes), size: bytes.length });
  }
}
