# search-console-mcp

A Cloudflare Worker that gives one Claude connector access to one Search Console property, and pulls that property's numbers into a git repo every day. The plan and its decisions are in [search-console-mcp#1](https://github.com/Performant-Web/search-console-mcp/issues/1); `README.md` is the setup guide. Org-wide rules are in the [factory](https://github.com/Performant-Web/factory): `PRINCIPLES.md`, `RISK.md`, `DECISIONS.md`.

## Rules

- **Thin pass-through.** A tool is a Search Console API method and takes that method's own request fields. Validate fields, fill only the ones left out, return Google's answer as it came. No canned reports, no summarising in the Worker.
- **The property is config, never a parameter.** No tool takes a site, and a test checks every tool refuses one.
- **Read-only by default.** A tool that changes Search Console is marked `write: true` and refuses to run without `confirm: true`, before anything reaches Google.
- **One person per deployment.** Sign-in is GitHub, and exactly `ALLOWED_GITHUB_LOGIN` gets in. A refused login is logged and nothing about it is stored.
- **Nothing person-specific in code.** A deployment is an `env` block in `wrangler.jsonc` plus its own secrets and KV namespace. Never commit a secret, a key file or `.dev.vars`.
- **Logs never hold a token or a key.** One JSON line per tool call (tool, parameters, login, time, duration, Google's status), per sign-in and per pull.
- **The pull writes raw files only**: `search-console/<property>/daily/<date>/`. It must stay inside the Workers Free plan (50 requests and 10 ms of CPU per run), so it does not read or rewrite history. The per-page and per-query files and the summary are built from the daily files by a script outside this repo (README, "The files").
- **Boring.** One Worker, KV only for what the OAuth library stores and one backfill flag. Dependencies: the OAuth library and the official MCP SDK. Ask before adding another.
- **Every change is high risk** (`.github/labeler.yml`): this Worker holds a Google key and signs people in. Mike approves each pull request.

## Layout

```
src/index.ts          entry: OAuth provider, /mcp, the cron
src/auth/             consent page, GitHub sign-in, the one-login check
src/mcp/              the MCP endpoint (stateless, JSON answers) and the tools
src/google.ts         service account sign-in and the Search Console API
src/pull/             the daily pull: dates, files, sitemap reader, the data repo, the run
test/                 Vitest, run inside workerd; Google and GitHub are answered by the tests
wrangler.jsonc        one `env` block per deployment
```

## Before you push

`npm run check` runs lint, typecheck, the tests and a dry-run build; CI runs the same. Tests never reach the network: `test/helpers.ts` has the fake `fetch` and a throwaway key. A change to a tool needs a test that it passes fields through unchanged and rejects bad ones by Google's field name. A change to sign-in needs a test through `worker.fetch` (see `test/worker.test.ts`).

Nothing is deployed from GitHub. Deploys are `wrangler deploy --env <name>` by the deployment's owner, or Workers Builds in their Cloudflare account.
