import { fileURLToPath } from 'node:url';
import type { Config } from 'tailwindcss';

const app = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default {
  darkMode: 'class',
  content: [app('./index.html'), app('./src/**/*.{vue,ts,css}')],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
      },
    },
  },
} satisfies Config;
