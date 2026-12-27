// window.GoalOrganogramAgent without loading agent.ts at boot (agent.ts is large and the
// first paint does not need it).
//
// installAgentStub() puts a small stand-in on window before the app mounts. Its handleMCP,
// callTool and execCLI load agent.ts on first use and return a Promise of the usual result
// (or reject with the usual error). Calls made before the load finishes run in the order
// they were made. Once agent.ts has loaded, the real API replaces the stand-in, so later
// calls return their result directly, as before. `tools` appears at that point too.
//
// preloadAgentApi() loads agent.ts when the browser is idle, after the first file sync. So
// callers that come a moment after the page loads already get the direct API.
import type { RpcRequest, ToolArgs } from './agent.ts';

type AgentApi = Window['GoalOrganogramAgent'];

let loading: Promise<AgentApi> | null = null;

// Loads agent.ts once and installs the real API on window.
export function loadAgentApi(): Promise<AgentApi> {
    loading ??= import('./agent.ts').then(module => {
        module.installAgentApi();
        return window.GoalOrganogramAgent;
    }, (error: unknown) => {
        // A failed load (say, offline before the service worker is ready) is tried again next time.
        loading = null;
        throw error;
    });
    return loading;
}

export function installAgentStub(): void {
    if (window.GoalOrganogramAgent) return;
    window.GoalOrganogramAgent = {
        handleMCP: (request: RpcRequest | null | undefined) => loadAgentApi().then(api => api.handleMCP(request)),
        callTool: (toolName: string | undefined, input?: ToolArgs) => loadAgentApi().then(api => api.callTool(toolName, input)),
        execCLI: (command: unknown) => loadAgentApi().then(api => api.execCLI(command)),
    };
}

// Loads the real API when the browser has nothing else to do.
export function preloadAgentApi(): void {
    const load = () => { loadAgentApi().catch(() => { /* The next call tries again. */ }); };
    if ('requestIdleCallback' in window) window.requestIdleCallback(load, { timeout: 3000 });
    else setTimeout(load, 200);
}
