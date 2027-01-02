## About

Goaal's web app: the goal map, chats, files and settings. It is made with Vue 3, PrimeVue and Tailwind.

The same build runs in two places. `packages/server` serves it on a computer, and [goaal.app](https://goaal.app) serves it
for a server online. Its settings are in [`.env.example`](.env.example), and are read when it is built.

## Run and test it

In the main folder:

| Command | What it does |
| --- | --- |
| `npm run dev` | Starts the web app for development |
| `npm run build:web` | Builds it into `dist` |
| `npm run typecheck` | Checks the types of everything |
| `npm test` | Runs the tests in `tests/e2e`, with the build. **Build first** |
| `npm test -- folders` | Runs only the files with this in their name |

With `PLAYWRIGHT_PORT` the tests use another port.

## How the code is split

| Place | What it does |
| --- | --- |
| `src/local-api.ts` | The only way to the server: `apiFetch`. It adds the sign-in and the open workspace, and reads what the person may do |
| `src/workspace-sync.ts` | Saves and loads goals, keeps a copy in the browser, and merges changes |
| `src/app/store.ts` | The state of the page, and every change to goals |
| `src/app/` | One file for each other part, without anything on screen |
| `src/components/` | What is on screen |
| `src/i18n/locales/` | The texts in 14 languages. `en.ts` comes first, and the others must have the same keys |

Goal rules that the server needs too are in `packages/server/src/shared/`.

## Workspaces

Goals are in **Drafts**, or in a workspace. Without a sign-in, everything is in Drafts. The overview (`PlaceOverview.vue`) is
there only when the server has workspaces (`workspaces: true` in `GET /api/info`) and is online.

- **One page shows one place.** The address says which: `?w=<id>`. Without it: Drafts. So two tabs can show two workspaces.
- Opening another place saves first, then loads the page again. Goals of two places are never in memory together.
- **Each workspace has its own copy in the browser.** Changes made without a connection stay in the copy of their workspace,
  and only go there. Copies without unsaved changes go when another place is opened.
- The overview covers the map, which stays as it was. Opening a goal closes it: see `showOverview` in `store.ts`.
- The row of goals has only the goals of one folder. Without the overview it has all goals, or nobody could reach them.
- A workspace can be empty: `{ tabs: [] }`. Do not assume that there is a goal. `hasGoal` in `store.ts` says so.

| File in `src/app/` | What it does |
| --- | --- |
| `places.ts` | The list of places, and opening, making, renaming, deleting and leaving them, and moving goals |
| `overview.ts` | Whether the overview is open, and which folder it shows |
| `goal-preview.ts` | The small picture of a goal map on its card: at most 17 tasks, however large the goal is |
| `access.ts` | What the person may do: `canRead`, `canEdit`, `isOwner` |
| `copies.ts` | The copies in the browser, and sending what waits in the ones that are not open |
| `refused.ts` | Changes that the server did not take, because the access changed. The person can download them |
| `workspace-people.ts` | The people of the open workspace, their access, and invites |
| `workspace-invite.ts` | The card of an invite link |
| `people-names.ts` | Names for `member/<id>/…`, from the workspace and from goals that are shared by code |

### What someone may do

The server says it in the header `Goaal-Access` of its answers. `apiFetch` reads it, and the page follows at once.

| Access | The page |
| --- | --- |
| Owner | Everything |
| Read and write | Everything, but no deleting of goals and folders, moving goals out, or sharing by code |
| Read | Shows the goals. Nothing can be changed |
| Write | Only a form to add a goal or a task (`AddOnly.vue`). **Write does not include read** |

Ask `canEdit` in every new action that changes goals, not only in its button: keys, dragging and agents come there too.

### Invite links

The code is after the `#`, so no server sees it in an address. The page takes it out of the address at once, and keeps it in
this tab during a sign-in.
