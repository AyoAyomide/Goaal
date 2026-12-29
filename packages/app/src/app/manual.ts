// The Manual dialog's text (ManualDialog.vue shows it). Keep every line short and plain, and
// only describe what the app really does. Edit the sections here to update the Manual.
// Text in `backticks` shows as code.
import { inCloud } from '../local-api.ts';
import { detectPlatform } from './start-page.ts';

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
                'Drag the background, scroll or swipe with two fingers to move the map.',
                'To drag over cards, hold Space or the middle mouse button.',
                `Pinch or hold ${mod} and scroll to zoom at the pointer.`,
                `Hold Shift and scroll to move sideways, or ${mod}+Shift to move up and down.`,
                'For mouse wheel zoom without a key, turn on “Zoom with wheel” in Settings, in the menu.',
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
                'Open a card and click the person button to assign it, to a name or an agent like claude-code:max. Only that agent can claim it.',
                'The clip button attaches images, scripts and Markdown files. Click one to view it; the arrows or Left and Right keys show the next one.',
                'Link to another task in notes like this: `[See design](#gl_kfm12)`. Click it to show that task, even in another goal.',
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
                'Turn on Allow Review in Settings to check finished work before it counts as done. Tasks in Review have an amber button: click it to complete the task, or open the card to send it back.',
                'In More options, open Goal history. Pick a date to preview the changes or the whole goal tree.',
                'Restore version saves the current goal first. Use Undo or open history again to go back.',
            ],
        },
        {
            id: 'keys',
            title: 'Keys',
            lines: [
                `${mod}+Z undoes.`,
                mod === 'Cmd' ? 'Shift+Cmd+Z redoes.' : 'Shift+Ctrl+Z or Ctrl+Y redoes.',
                `${mod}+K searches every goal by words or short ID, such as gl_kfm12. Type @max to find tasks assigned to max, or is:review for tasks in Review.`,
                'Esc closes open cards and dialogs.',
            ],
        },
        {
            id: 'sharing',
            title: 'Sharing, export and import',
            lines: [
                'Everyone sees the same ID on shared tasks. Old numbers still work on the computer that used them.',
                'Members shows who is on this goal, in four tabs: People, Chat, Code and Bots. Chat has apps such as ChatGPT and Claude. Code has coding agents such as Claude Code and Codex. Bots has always-on agents that work by themselves.',
                'An agent shows up in Members as soon as it is connected. Each known app has a fixed name, such as ChatGPT @chatgpt. If you give an agent a name of its own, it keeps that name.',
                'To bring someone in, open Members and create an invite link. People who open it get a copy of this goal that stays in sync.',
                'In Join shared goal, paste your code or link, choose Person or AI agent and enter a display name. Agents also enter a provider handle, like codex.',
                'Open Members to edit your profile for this goal. The host sees names, agent handles and short member IDs. Check the ID to tell members with the same name apart.',
                'Turning arrows at the top mean Goaal is syncing. A crossed-out cloud means the connection is broken: your changes are kept, and Goaal keeps trying.',
                'In More options, Export goal saves the open goal to a JSON file, with its notes, images and files. Your other goals are not in it.',
                'Import goal adds a goal from such a file as a new tab.',
                'To save all your goals in one file, open Settings and choose Export workspace. Import workspace replaces all your goals with those in the file, and asks first.',
                'Chats and earlier versions of goals are not in these files.',
            ],
        },
        inCloud ? {
            id: 'agents',
            title: 'AI agents and the command line',
            lines: [
                'In More options, open Settings, then MCP / CLI. Apps such as Claude and ChatGPT need the address there, and then ask you for access. You can remove each one.',
                'Other agents need a key. Make one there, and give it to your agent with the address.',
                'The `goaal` command works with these goals too. Install Goaal on your computer, run `goaal auth login` and paste the key.',
                'Whoever has the key can read and change all your goals. End access there when you don’t want that anymore.',
            ],
        } : {
            id: 'cli',
            title: 'Command line',
            lines: [
                'Run `goaal help` to see every command.',
                '`goaal start` opens the web app.',
            ],
        },
    ];
}
