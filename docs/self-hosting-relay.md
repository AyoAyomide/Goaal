# Self-hosting a relay

A relay carries shared goals between computers. It stores only encrypted goals.
The key is in the share code and never reaches the relay. See [sharing.md](sharing.md).

New shares use Goaal's hosted relay (`https://relay.goaal.app`) by default. Run your own if you
want your shared goals on your own server. Then point Goaal at it with `goaal share relay <url>`.

## Option 1: `goaal relay` (simplest)

Runs a small relay from the `goaal` command. Good for a home network, a small server or a test.

```sh
goaal relay                                   # 127.0.0.1:8787, data in ./goaal-relay-data
goaal relay --host 0.0.0.0 --port 8787 --relay-dir /var/lib/goaal-relay
```

- To use it across the internet, put it behind HTTPS (a reverse proxy such as Caddy or nginx).
- Then, on each computer that creates shares: `goaal share relay https://relay.example.com`.
  The relay address goes inside the share code, so people who join need nothing else.
- Supports the key proof and removing members. Syncs by polling every few seconds.

## Option 2: Cloudflare relay (`relay/worker/`)

The new relay. It adds live updates over WebSockets, a key proof on every call and removing members.
It runs on Cloudflare Workers with Durable Objects and R2.
**It is not deployed as a public relay yet.** You can run it on your own Cloudflare account.

```sh
cd relay/worker
npm install
npm run dev                              # local, no Cloudflare login needed
goaal share relay http://localhost:8787
```

To deploy it, follow "Deploy" in [relay/worker/README.md](../relay/worker/README.md).

## Option 3: Cloud Run relay (`relay/`)

The older relay: Express, Firestore and Cloud Storage. It is being replaced by the Cloudflare relay.
It does not support removing members. See [relay/README.md](../relay/README.md).

## Safety

- Always use HTTPS between Goaal and a relay on the internet.
- The relay sees share IDs, member IDs, sizes and times, but not goal content.
- A relay keeps a share until the host stops sharing. Back up your own goals with `goaal export`.
