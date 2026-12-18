export default {
  darkMode: 'class',
  content: { relative: true, files: ['./index.html', './src/**/*.{vue,ts,js,css}'] },
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
      },
    },
  },
};
