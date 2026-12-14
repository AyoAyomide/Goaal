# Live JSON events

While Goaal runs, other programs can listen for writes to `workspace.json` (the
goal index, rewritten on every goal save) and
`chats.json` in the same data folder. Direct writes and atomic file replacements
are detected, including changes made by the CLI, MCP, or browser storage API.

```sh
goaal events              # Keep listening; one JSON event per line
goaal events --once       # Exit after the first file-change tick
curl -N http://127.0.0.1:4317/api/events
```

Use the URL from `goaal status` if you chose a different port. The CLI finds it
automatically. Press Ctrl+C to stop listening; Goaal keeps running.

A tick looks like this:

```json
{"id":"server-id:1","type":"tick","timestamp":"2026-12-04T12:00:00Z","file":"chats.json","change":"updated"}
```

Browser code served from the same Goaal origin can listen too:

```js
const events = new EventSource('/api/events');
events.addEventListener('tick', event => {
  const change = JSON.parse(event.data);
  console.log('Reload this file:', change.file);
});
events.addEventListener('ready', () => console.log('Read current state now.'));
events.addEventListener('reset', () => console.log('Reread state; some events may be missing.'));
// events.close() stops this listener.
```

The [SSE stream](https://html.spec.whatwg.org/multipage/server-sent-events.html)
supports `Last-Event-ID` and replays up to 128 recent events. The CLI reconnects
automatically. After a server restart or a gap beyond retained history, a `reset`
event tells consumers to reread current state. New listeners get `ready` and
should read current state before waiting for changes.

Native file watching groups rapid writes; a one-second polling fallback detects
changes when native notifications are unavailable. Ticks may be grouped or
repeated, so reread the latest JSON and use message IDs/revisions to avoid doing
work twice. Events are change signals, not a durable work queue. They contain no
file contents or control tokens. Only the two data files are watched; runtime
files such as `preview.json` are excluded. The event stream is local and does not
enable automatic agent execution. It is served by `goaal`, not the Vite dev server.
