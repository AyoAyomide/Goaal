import { fileURLToPath } from 'node:url';
import type { Config } from 'tailwindcss';

const app = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

// A colour from public/brand/tokens.css. Tailwind can't make a CSS variable see-through by itself: without this it
// leaves out a class such as bg-card/95, with no warning.
const token = (name: string) => (({ opacityValue }: { opacityValue?: string }) =>
  !opacityValue || opacityValue.startsWith('var(')
    ? `var(${name})`
    : `color-mix(in srgb, var(${name}) calc(${opacityValue} * 100%), transparent)`) as unknown as string;

export default {
  darkMode: 'class',
  content: [app('./index.html'), app('./src/**/*.{vue,ts,css}')],
  theme: {
    extend: {
      fontFamily: {
        display: ['Plus Jakarta Sans', 'Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        canvas: token('--surface-canvas'),
        band: token('--surface-band'),
        card: token('--surface-card'),
        elevated: token('--surface-elevated'),
        subtle: token('--surface-subtle'),
        ink: token('--ink-primary'),
        muted: token('--ink-muted'),
        line: token('--border-subtle'),
        'line-strong': token('--border-strong'),
        brand: {
          DEFAULT: token('--accent-primary'),
          hover: token('--accent-primary-hover'),
          soft: token('--goaal-indigo-soft'),
          border: token('--goaal-indigo-border'),
        },
        state: {
          pending: token('--state-pending'),
          working: token('--state-working'),
          done: token('--state-done'),
        },
      },
    },
  },
} satisfies Config;
