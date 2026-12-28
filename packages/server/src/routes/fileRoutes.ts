// The routes for images. They are the same with and without sign-in.
import type { Logger } from '../helpers/@logger.ts';
import type { GoalEnv } from '../types/_interface.ts';
import routeMD from './middleware/index.ts';
import { routePath } from './path.ts';
import { failedWith, wrongMethod } from './router.ts';
import type { Routes } from './router.ts';
import AttachmentRead from './service/attachmentRead.ts';
import AttachmentSave from './service/attachmentSave.ts';

export function addFileRoutes(route: Routes<GoalEnv>, { logger }: { logger: Logger }): void {
  const imageFailed = failedWith(logger, 'Could not read or save the image.');

  route.post(routePath.attachments, imageFailed, ...routeMD.attachmentSaveMD, c => new AttachmentSave(c).execute());

  for (const path of [routePath.attachments, routePath.attachment]) {
    route.get(path, imageFailed, ...routeMD.attachmentReadMD, c => new AttachmentRead(c).execute());

    route.all(path, wrongMethod('Use POST /api/attachments or GET /api/attachments/<sha256>.'));
  }
}
