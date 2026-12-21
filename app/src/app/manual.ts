// The Manual dialog's text (ManualDialog.vue shows it). Keep every line short and plain, and
// only describe what the app really does. Edit the sections here to update the Manual.
// Text in `backticks` shows as code.
import { detectPlatform } from './local-connect.ts';

export interface ManualSection {
    id: string;
    title: string;
    lines: string[];
}

// Macs, iPhones and iPads use Cmd; everything else uses Ctrl.
export function modKey(): 'Cmd' | 'Ctrl' {
    return detectPlatform() === 'mac' || /iphone|ipad/i.test(navigator.userAgent) ? 'Cmd' : 'Ctrl';
}

export function manualSections(mod: 'Cmd' | 'Ctrl' = modKey()): ManualSection[] {
    return [
        {
            id: 'map',
            title: 'Map',
            lines: [
                'Drag the background to move the map.',
                'Scroll or pinch to zoom.',
                'The map buttons zoom in, zoom out and fit the goal on screen.',
            ],
        },
        {
            id: 'tasks',
            title: 'Tasks',
            lines: [
                'Click + on a card to add a sub-task.',
                'Click the check mark to finish a task. Click it again to reopen it.',
                'Click a card to open it. Edit the title at the top.',
                'Notes use Markdown. Write - [ ] to add a checkbox.',
                'The clip button attaches images, scripts and Markdown files.',
                'Link to another task in notes like this: `[See design](#id_12)`. Click it to show that task, even in another goal.',
                'The bin button deletes a task.',
            ],
        },
        {
            id: 'goals',
            title: 'Goals',
            lines: [
                'Click + next to the tabs to start a new goal.',
                'Click a tab to switch goals. Double-click it to rename the goal.',
                'Drag a tab, or press Alt+Shift+Left or Right, to move it.',
                'Set a deadline with the calendar button on the top card, or Goal deadline in the menu.',
            ],
        },
        {
            id: 'keys',
            title: 'Keys',
            lines: [
                `${mod}+Z undoes.`,
                mod === 'Cmd' ? 'Shift+Cmd+Z redoes.' : 'Shift+Ctrl+Z or Ctrl+Y redoes.',
                `${mod}+K searches every goal by words or short ID, such as id_12.`,
                'Esc closes open cards and dialogs.',
            ],
        },
        {
            id: 'sharing',
            title: 'Sharing, export and import',
            lines: [
                'Share goal gives you a share code (GOAAL-…). People who paste it get a copy of this goal that stays in sync.',
                'Join shared goal adds a goal from a share code someone sent you. Old share links still work.',
                'If you shared the goal, the share dialog lists who joined. People show by name once they run `goaal config set name "Their name"`; otherwise as Member and a short ID.',
                'Export saves all your goals to a JSON file.',
                'Import loads a JSON file. A full backup replaces your goals. A single goal is added as a new tab.',
            ],
        },
        {
            id: 'cli',
            title: 'Command line',
            lines: [
                'Run `goaal help` to see every command.',
                '`goaal start` opens the web app.',
                'Run `goaal config set open hosted` or `goaal config set open local` to pick which copy it opens.',
            ],
        },
    ];
}
