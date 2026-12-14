// PrimeVue theme: Aura with an indigo primary colour and neutral surfaces, matching the
// app's Tailwind palette (indigo accents; neutral-900/800 dark mode; white light surfaces).
import { definePreset } from '@primeuix/themes';
import Aura from '@primeuix/themes/aura';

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
