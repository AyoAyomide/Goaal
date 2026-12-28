import type { RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class AttachmentSave {
  readonly c: RouteContext;
  constructor(c: RouteContext) { this.c = c; }

  async execute(): Promise<Response> {
    const bytes = this.c.locals.bytes!;
    return Echo.Passed({ sha256: await this.c.env.repository.attachments.save(Buffer.from(bytes.buffer)), size: bytes.length });
  }
}
