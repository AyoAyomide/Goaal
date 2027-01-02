// The Manual dialog's text (ManualDialog.vue shows it). Keep every line short and plain, and
// only describe what the app really does. Edit the sections here to update the Manual.
// Text in `backticks` shows as code.
import { inCloud, person, signInUrl } from '../local-api.ts';
import { hasPlaces } from './places.ts';
import { detectPlatform } from './start-page.ts';
import { t } from '../i18n/index.ts';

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
    const redo = mod === 'Cmd' ? 'Shift+Cmd+Z' : 'Shift+Ctrl+Z / Ctrl+Y';
    return [
        {
            id: 'map',
            title: t('manual.map.title'),
            lines: [
                t('manual.map.1'),
                t('manual.map.2', { mod }),
                t('manual.map.3'),
            ],
        },
        {
            id: 'tasks',
            title: t('manual.tasks.title'),
            lines: [
                t('manual.tasks.1'),
                t('manual.tasks.2'),
                t('manual.tasks.3'),
                t('manual.tasks.4'),
            ],
        },
        {
            id: 'goals',
            title: t('manual.goals.title'),
            lines: [
                t('manual.goals.1'),
                t('manual.goals.2'),
                t('manual.goals.3'),
            ],
        },
        ...(hasPlaces.value ? [{
            id: 'places',
            title: t('manual.places.title'),
            lines: [t('manual.places.1'), t('manual.places.2'), t('manual.places.3'), t('manual.places.4')],
        }] : []),
        {
            id: 'keys',
            title: t('manual.keys.title'),
            lines: [
                t('manual.keys.1', { mod, redo }),
                t('manual.keys.2', { mod }),
                t('manual.keys.3'),
            ],
        },
        {
            id: 'chat',
            title: t('manual.chat.title'),
            lines: [t('manual.chat.1'), t('manual.chat.2'), t('manual.chat.3')],
        },
        {
            id: 'sharing',
            title: t('manual.sharing.title'),
            lines: [
                t('manual.sharing.1'),
                t('manual.sharing.2'),
                t('manual.sharing.3'),
            ],
        },
        inCloud ? {
            id: 'agents',
            title: t('manual.agents.title'),
            lines: [
                // With sign-in, the command opens the browser unless a guest asks for the key.
                person ? t('manual.agents.signedIn') : t('manual.agents.1').replace('goaal auth login', signInUrl ? 'goaal auth login --key' : 'goaal auth login'),
                t('manual.agents.2'),
            ],
        } : {
            id: 'cli',
            title: t('manual.cli.title'),
            lines: [
                t('manual.cli.1'),
                t('manual.cli.2'),
            ],
        },
    ];
}
