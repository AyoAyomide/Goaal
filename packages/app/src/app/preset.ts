// PrimeVue theme: Aura with World Tree Emerald primary colour and Warm Paper (light) /
// Deep Obsidian (dark) surfaces matching packages/app/public/brand/tokens.css.
import { definePreset } from '@primeuix/themes';
import base from '@primeuix/themes/aura/base';
import button from '@primeuix/themes/aura/button';
import dialog from '@primeuix/themes/aura/dialog';
import inputtext from '@primeuix/themes/aura/inputtext';
import menu from '@primeuix/themes/aura/menu';
import message from '@primeuix/themes/aura/message';
import textarea from '@primeuix/themes/aura/textarea';
import tooltip from '@primeuix/themes/aura/tooltip';

// Aura with only the components the app uses. The full Aura preset holds tokens for about
// 80 components and was a large part of the first download. Add a component here when you
// start using a new PrimeVue component. Aura's extra css is left out: it only styles list,
// menu and table components the app does not use.
const Aura = { ...base, components: { button, dialog, inputtext, menu, message, textarea, tooltip } };

const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
const palette = (name: string): Record<string, string> =>
    Object.fromEntries(shades.map(shade => [shade, `{${name}.${shade}}`]));

const warmPaperSurface = {
    0: '#FFFFFF',
    50: '#F7F7F3',
    100: '#F1F2EC',
    200: '#E2E3DC',
    300: '#CDD0C8',
    400: '#94A3B8',
    500: '#64748B',
    600: '#4E5666',
    700: '#334155',
    800: '#1E293B',
    900: '#11131A',
    950: '#090A0D',
};

const deepObsidianSurface = {
    0: '#FFFFFF',
    50: '#F5F6FA',
    100: '#E2E5EE',
    200: '#C8CDD9',
    300: '#9AA1B2',
    400: '#7B8396',
    500: '#5C6478',
    600: '#3D4354',
    700: '#272B38',
    800: '#1B1E28',
    900: '#14161D',
    950: '#090A0D',
};

export const GoaalPreset = definePreset(Aura, {
    semantic: {
        primary: palette('emerald'),
        colorScheme: {
            light: {
                primary: {
                    color: '{primary.700}',
                    inverseColor: '#FFFFFF',
                    hoverColor: '{primary.800}',
                    activeColor: '{primary.900}',
                },
                surface: warmPaperSurface,
            },
            dark: {
                primary: {
                    color: '{primary.400}',
                    inverseColor: '#090A0D',
                    hoverColor: '{primary.300}',
                    activeColor: '{primary.200}',
                },
                surface: deepObsidianSurface,
            },
        },
    },
});
