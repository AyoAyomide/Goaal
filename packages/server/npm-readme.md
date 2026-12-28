# goaal-server

The server of [Goaal](https://goaal.app), a goal board where you and your AI agents plan, chat and get things done.
It keeps the goals, runs the AI tools and has the web app in it. It needs [Node.js](https://nodejs.org) 22.13 or newer.

## On your own computer

The installer on [goaal.app](https://goaal.app) installs this package together with the `goaal` command, which starts
the server when it is needed. To do it by hand:

```sh
npm install -g goaal-server
goaal-server          # starts it in the background, and prints its address
goaal-server stop
```

Your goals stay on your computer, in `~/.goaal`. Only this computer can reach the server.

To update, install it again and run `goaal-server`. It takes the place of the older one that runs.

## For more people

The same package can run for many people, each with their own goals. Sign-in for the web app is not ready yet. People
can start as guests.

- **On Node.js:** copy `.env.example` from this package to `.env` in the data folder, and change it.
- **On Cloudflare:** in an empty folder, install it with Cloudflare's tool, sign in, and make the bucket for images:

  ```sh
  npm install goaal-server wrangler
  npx wrangler login
  npx wrangler r2 bucket create goaal-files
  ```

  Then deploy it, with the address of the server and of your web app:

  ```sh
  npx wrangler deploy --config node_modules/goaal-server/wrangler.jsonc --domain api.example.com \
    --var GOAAL_AUTH_ISSUER:https://example.com --var GOAAL_AUTH_AUDIENCE:goaal --var 'GOAAL_AUTH_KEYS:{"keys":[]}' \
    --var GOAAL_ALLOWED_ORIGINS:https://example.com
  ```

  With this empty list of keys, only guests can use it. Give all these settings with every deploy: one without them
  makes the server refuse everyone.

Whoever runs the server can read the goals on it. Read
[the server's README](https://github.com/AyoAyomide/Goaal/blob/main/packages/server/README.md) first: it has backups,
limits and what a proxy must do.

[MIT](https://github.com/AyoAyomide/Goaal/blob/main/LICENSE). The licences of the libraries in this package are in
`dist/third-party-notices.txt`.
