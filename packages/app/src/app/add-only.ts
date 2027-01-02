// What someone who may only add has typed and added here (AddOnly.vue). The form is on the page and in the overview, and
// the IDs of what they added show nowhere else, so this stays while the page is open.
import { reactive } from 'vue';

export const adding = reactive({ kind: 'goal' as 'goal' | 'task', title: '', parentId: '', added: [] as string[] });
