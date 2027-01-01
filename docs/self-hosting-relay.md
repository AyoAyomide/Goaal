# Self-hosting a relay

A relay carries shared goals between computers. It stores only encrypted goals.
The key is in the share code and never reaches the relay. See [sharing.md](sharing.md).

To share goals from your computer you need a relay, and you run it yourself, from
[packages/relay](../packages/relay). Goaal's own relay is only for goals online, and refuses
everyone else. There are two ways.

## On your own computer or server

It needs Node.js 22 or newer and Git. It needs no Cloudflare account.

```sh
git clone https://github.com/AyoAyomide/Goaal.git
cd Goaal/packages/relay
npm ci
npm start                                                       # http://127.0.0.1:8787, data in ./data
npm start -- --port 9000 --data ~/goaal-relay                    # another port and folder
```

Then, on each computer that creates shares: `goaal share relay http://localhost:8787`.
The relay address goes inside the share code, so people who join need nothing else.

If you build Goaal's web app yourself, put the address in `packages/app/.env` as `GOAAL_RELAY_URL`, next to your other
settings (see [.env.example](../packages/app/.env.example)). The share window then uses it without asking. The
web app in the `goaal-server` package has no relay set, so there the window asks once.

- **For other computers, put it behind HTTPS** with a reverse proxy, such as Caddy or nginx, also on a home
  network. If the proxy runs on another computer, add `--host 0.0.0.0`. The proxy must pass WebSockets on. Then use `goaal share relay https://relay.example.com`.
  Goaal accepts plain `http://` only for an address on the same computer.
- **Limit requests in the proxy.** The relay's own limit on requests is off here, because behind a proxy
  everyone has the same address. For the same reason all people together can create 30 shares an hour.
  Change that with `CREATE_LIMIT_PER_HOUR=100 npm start`.
- **It runs in Cloudflare's local runtime** (`wrangler dev`), which Cloudflare makes for development.
  It suits a family or a team. For many people, use the other way.
- **Back up the data folder** while the relay is stopped.
- To update: `git pull && npm ci`, then start it again.

- **If you run a Goaal server with sign-in too**, start the relay with `SERVER_URL=https://goals.example.com npm start`. The
  relay then tells that server at once when a shared goal changed. Without it, the server asks every few seconds.

## On your own Cloudflare account

It needs Node.js 22 or newer, Git and a Cloudflare account with R2 turned on. Check Cloudflare's prices and limits for
Workers, Durable Objects and R2 first.

```sh
git clone https://github.com/AyoAyomide/Goaal.git
cd Goaal/packages/relay
npm ci
npm run setup
```

It opens your browser to sign in to Cloudflare, makes a bucket for the encrypted goals, and puts the relay online.
At the end it prints the command to run on each computer that shares goals: `goaal share relay https://…`.

To update: `git pull && npm ci && npm run setup`.

## From `goaal relay` (Goaal 1.5 and older)

Goaal 2.0 no longer has the `goaal relay` command, so that there is one relay to maintain. A relay that
still runs with Goaal 1.5 keeps working with Goaal 2.0. To move to the new one:

1. Start the new relay, and set it with `goaal share relay <url>`.
2. For each goal you shared: `goaal share stop <goal>`, then `goaal share create <goal>`.
3. Send people the new code. They keep their copy of the goal. They delete that copy first, and then join.

The data of the old relay cannot be moved.

## Safety

- Always use HTTPS between Goaal and a relay on the internet.
- The relay sees share IDs, member IDs, sizes and times, but not goal content.
- A share that nobody opens for 90 days is deleted from the relay. Everyone keeps their own copy.
  Back up your goals with `goaal export`.
