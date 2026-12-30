import { fileURLToPath } from 'node:url';
import type { Config } from 'tailwindcss';

const app = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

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
        canvas: 'var(--surface-canvas)',
        band: 'var(--surface-band)',
        card: 'var(--surface-card)',
        elevated: 'var(--surface-elevated)',
        subtle: 'var(--surface-subtle)',
        ink: 'var(--ink-primary)',
        muted: 'var(--ink-muted)',
        line: 'var(--border-subtle)',
        'line-strong': 'var(--border-strong)',
        brand: {
          DEFAULT: 'var(--accent-primary)',
          hover: 'var(--accent-primary-hover)',
          soft: 'var(--goaal-indigo-soft)',
          border: 'var(--goaal-indigo-border)',
        },
        state: {
          pending: 'var(--state-pending)',
          working: 'var(--state-working)',
          done: 'var(--state-done)',
        },
      },
    },
  },
} satisfies Config;
