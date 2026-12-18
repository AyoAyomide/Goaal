# The web app

Goaal's web app comes in two copies that show the same goals:

- **This computer's copy** at [127.0.0.1:4317](http://127.0.0.1:4317), served by the
  `goaal` app itself. It works without internet, and needs no pairing.
- **The hosted site** at [ayoayomide.github.io/Goaal](https://ayoayomide.github.io/Goaal/).
  It always has the newest version of the app, but keeps no goals: it reads and saves
  them through the goaal app on your computer.

Either way your goals stay in `~/.goaal/` on your computer. Use whichever you like;
changes made in one appear in the other within a few seconds.

## Choose which one opens

```sh
goaal start              # opens your preferred copy (this computer's by default)
goaal start --hosted     # the hosted site, this time
goaal start --local      # this computer's copy, this time
goaal config set open hosted    # or: local
```

The same setting is in the web app under **More (⋯) → Opens**.

## Pairing the hosted site

So that no other website can use your goals, the hosted site must be paired with your
computer once per browser. `goaal start --hosted` does this for you: it opens the site
with a one-time code in the address. Or run `goaal pair` and type the code it shows
into the site. Codes work once and expire after 10 minutes. `goaal unpair` unpairs
every browser.

The first time, your browser may ask whether the site may use apps or devices on your
computer or local network. Choose **Allow**; the site only talks to Goaal at
`127.0.0.1`.

**Safari** doesn't let websites reach apps on your computer, so the hosted site can't
connect there. Use `goaal start --local`, or the hosted site in Chrome, Edge, or Firefox.

## When the site says…

- **Goaal isn't running on this computer**: install it with the command shown, or run
  `goaal start`.
- **Update Goaal to continue**: the site needs a newer `goaal`. Run the installer again;
  your goals are kept.
- **Pair this browser with Goaal**: run `goaal pair` and enter the code.

On a phone, the site explains that Goaal runs on a computer.

## Self-hosting the site

The site is the `dist/` folder built with `GOAAL_BASE` set to its path, for example
`GOAAL_BASE=/ npm run build:web` for a domain of its own. Then tell each goaal which
site to trust: `goaal config set hosted-url https://goals.example.com/` (or set
`DEFAULT_HOSTED_URL` in `server/settings.ts` for everyone). Only that site's origin may
pair; requests from any other site are refused.
