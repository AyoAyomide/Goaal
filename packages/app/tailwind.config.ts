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
    },
  },
} satisfies Config;
