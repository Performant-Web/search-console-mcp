# Hosting sitesignals

The README's "Try it" is the short path. This page is what sits behind it.

## What runs where

| Part | Where | Needs |
|---|---|---|
| `src/core/` | anywhere JavaScript runs | `fetch` and Web Crypto. No Node and no Workers APIs: a separate build and a lint rule fail if it reaches for either |
| `src/server/app.ts` | any host that speaks `Request` and `Response` | [Hono](https://hono.dev). It is told the settings and who is calling by the host's entry file |
| `src/server/workers.ts`, `signin.ts` | Cloudflare Workers | Cloudflare's OAuth library and a KV namespace |
| `bin/stdio.mjs` | Node 22 or newer | the built core (`dist/core`) |

## Cloudflare Workers

This is the host with an entry file today. Setup is in the README. What it gives you:

- **Sign-in.** The Worker is its own OAuth server (Cloudflare's `workers-oauth-provider`): dynamic client registration, client ID metadata documents, PKCE, one-hour access tokens with refresh, all kept in the Worker's own KV namespace. You sign in with GitHub, and only the login in `ALLOWED_GITHUB_LOGIN` gets in. Any other login is refused and logged; nothing about it is stored. The GitHub token is used once to read your login and is not kept.
- **Which clients.** It registers Claude (`claude.ai`, which also covers the desktop and mobile apps) and apps that listen on your own computer, such as Claude Code. A client that sends people back to any other address is refused. Open an issue for a client you need.
- **A sign-in that changes browsers.** A client's own window can hand the GitHub step to your default browser, which has none of the Worker's cookies. The `state` GitHub returns is still checked against KV (ten minutes, once), and that browser gets a page that names the client and asks you to finish. Nothing is granted before its button is pressed, so a link someone else made cannot finish a sign-in on your GitHub session unseen. In one browser there is no extra page.
- **Logs.** One JSON line per tool call in Workers Logs: the tool, its parameters, the GitHub login, the time, how long it took and Google's status. One line per sign-in and per refused sign-in. One line with `"event":"error"` for anything that failed: a wrong setting, a request the MCP transport refused, or an error inside the OAuth library, with where it happened. Never a token or a key.
- **Settings.** `MODULES` and `ALLOW_WRITES` are in `wrangler.jsonc`. The four secrets are set with `npx wrangler secret put`; the key from its file (`npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY < path/to/key.json`), because the prompt keeps one line of a pasted file. A setting that cannot work is named on the sign-in page and in the answer to a call, never with its value.
- **Deploys.** Nothing is deployed from GitHub Actions, and no Cloudflare credential is stored in GitHub. Run `npx wrangler deploy` yourself, or connect your copy of the repo to Workers Builds in your own Cloudflare account.
- **Cost.** It fits the Workers Free plan: a tool call is one to four requests to Google.

### Turn it off

- **Sign everyone out:** delete every key in the Worker's KV namespace (Cloudflare dashboard → Storage & Databases → KV). Every token, grant and registered client is gone, and each client has to sign in again.
- **Cut it off from Google:** remove the service account from the property's users in Search Console, or delete its key in Google Cloud.
- **Cut off the sign-in:** rotate the OAuth App's client secret on GitHub and run `npx wrangler secret put GITHUB_CLIENT_SECRET` again.
- **Remove it:** `npx wrangler delete`.

## Other hosts

Not written yet. `createApp` in `src/server/app.ts` is the whole MCP endpoint and runs on Node, Bun, Deno, Vercel, Netlify and Lambda as it is. What each still needs is an entry file that gives it two things:

- **`config`**: where the service account key, `MODULES` and `ALLOW_WRITES` come from on that host.
- **`login`**: who is calling. The app refuses a request when this is empty, so a host cannot serve the endpoint to the open internet by leaving it out.

The second one is the work. The sign-in in this repo uses Cloudflare's library and KV, so another host needs its own way to know who is calling before it is safe to put on a public address. Until an entry for your host exists, use Workers, or run it locally with `npx`.

## Local (stdio)

`bin/stdio.mjs` is the same core with no sign-in: whoever can start the program can read the key anyway. It reads `GOOGLE_SERVICE_ACCOUNT_KEY` (the JSON, or the path of the key file), `MODULES` and `ALLOW_WRITES` from its environment, and writes its one line per tool call to stderr.
