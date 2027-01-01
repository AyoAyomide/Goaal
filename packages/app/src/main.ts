// Web app entry: Vue 3 + PrimeVue bootstrap. All app logic lives in src/app/ (see store.ts).
// First: it takes the codes and tokens of a sign-in out of the address.
import './app/sign-in-address.ts';
import { createApp } from 'vue';
import PrimeVue from 'primevue/config';
import ToastService from 'primevue/toastservice';
import ConfirmationService from 'primevue/confirmationservice';
import Tooltip from 'primevue/tooltip';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/plus-jakarta-sans/latin-500.css';
import '@fontsource/plus-jakarta-sans/latin-600.css';
import '@fontsource/plus-jakarta-sans/latin-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import './styles/app.css';
import './styles/windows.css';
import App from './App.vue';
import { GoaalPreset } from './app/preset.ts';
import { installAgentStub, removeDevelopmentWorkers, startApp } from './app/boot.ts';
import { initLocale } from './i18n/index.ts';

async function main(): Promise<void> {
    initLocale();
    if (await removeDevelopmentWorkers()) return;
    // As before, the agent API is available before the first file sync finishes. It starts as a
    // small stand-in that loads agent.ts on first use (see app/agent-api.ts).
    installAgentStub();
    const app = createApp(App);
    app.use(PrimeVue, {
        theme: {
            preset: GoaalPreset,
            options: {
                darkModeSelector: '.dark',
                cssLayer: { name: 'primevue', order: 'tailwind-base, primevue, tailwind-utilities' },
            },
        },
    });
    app.use(ToastService);
    app.use(ConfirmationService);
    app.directive('tooltip', Tooltip);
    app.mount('#app');
    await startApp();
}

void main();
