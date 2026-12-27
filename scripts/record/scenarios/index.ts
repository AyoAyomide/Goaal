import type { Scenario } from '../scenario.ts';
import { api } from './api.ts';
import { largeData, refused, savedBy } from './data.ts';
import { files } from './files.ts';
import { goalCommands, goalTools } from './goals.ts';
import { help, install } from './setup.ts';
import { shareApi, shareCommands } from './share.ts';
import { chatTools, workCommands, workTools } from './work.ts';

export const SCENARIOS: Record<string, (scenario: Scenario) => Promise<void>> = {
  help,
  'goal-tools': goalTools,
  'goal-commands': goalCommands,
  'work-tools': workTools,
  'chat-tools': chatTools,
  'work-commands': workCommands,
  files,
  api,
  'share-commands': shareCommands,
  'share-api': shareApi,
  install,
  // Goaal 1.0 kept each goal in one file and all chats in another. 1.1 to 1.4 had a folder for each
  // goal, from 1.4 with its earlier versions. 1.5 has a database.
  'data-1.0': savedBy('1.0'),
  'data-1.2': savedBy('1.2'),
  'data-1.4': savedBy('1.4'),
  'data-1.5': savedBy('1.5'),
  'data-large': largeData,
  'data-refused': refused,
};
