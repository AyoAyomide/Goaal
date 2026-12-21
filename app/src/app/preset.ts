// PrimeVue theme: Aura with an indigo primary colour and neutral surfaces, matching the
// app's Tailwind palette (indigo accents; neutral-900/800 dark mode; white light surfaces).
import { definePreset } from '@primeuix/themes';
import base from '@primeuix/themes/aura/base';
import button from '@primeuix/themes/aura/button';
import dialog from '@primeuix/themes/aura/dialog';
import inputtext from '@primeuix/themes/aura/inputtext';
import message from '@primeuix/themes/aura/message';
import textarea from '@primeuix/themes/aura/textarea';
import tooltip from '@primeuix/themes/aura/tooltip';

// Aura with only the components the app uses. The full Aura preset holds tokens for about
// 80 components and was a large part of the first download. Add a component here when you
// start using a new PrimeVue component. Aura's extra css is left out: it only styles list,
// menu and table components the app does not use.
const Aura = { ...base, components: { button, dialog, inputtext, message, textarea, tooltip } };

const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
const palette = (name: string): Record<string, string> =>
    Object.fromEntries(shades.map(shade => [shade, `{${name}.${shade}}`]));

export const GoaalPreset = definePreset(Aura, {
    semantic: {
        primary: palette('indigo'),
        colorScheme: {
            light: {
                surface: { 0: '#ffffff', ...palette('neutral') },
            },
            dark: {
                surface: { 0: '#ffffff', ...palette('neutral') },
            },
        },
    },
});
