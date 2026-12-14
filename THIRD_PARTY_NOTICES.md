# Third-party notices

Goaal's source license does not replace the licenses of its dependencies.

- **Lucide icons:** ISC, with MIT notices for icons derived from Feather.
  The full notice is in [public/licenses/lucide.txt](public/licenses/lucide.txt).
- **Inter fonts, distributed by Fontsource:** SIL Open Font License 1.1.
  The full notice is in [public/licenses/inter.txt](public/licenses/inter.txt).

- **Marked (Markdown rendering):** MIT; see [public/licenses/marked.txt](public/licenses/marked.txt).
- **DOMPurify (HTML sanitizing):** distributed under Apache-2.0; see [public/licenses/dompurify.txt](public/licenses/dompurify.txt).
- **highlight.js (code highlighting):** BSD-3-Clause; see [public/licenses/highlightjs.txt](public/licenses/highlightjs.txt).
- **Vue (web app framework):** MIT; see [public/licenses/vue.txt](public/licenses/vue.txt).
- **PrimeVue 4 and its Aura theme (`primevue`, `@primevue/core`, `@primeuix/*`):** MIT; see [public/licenses/primevue.txt](public/licenses/primevue.txt).

These notice files are copied into `dist/licenses/` during a build.
When updating these packages, copy their current `LICENSE` files into those paths.
Other dependencies retain the license files supplied in their npm packages;
consult `package-lock.json` for the exact versions.
