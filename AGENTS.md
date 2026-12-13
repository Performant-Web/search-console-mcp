# sitesignals

An MCP server that gives an AI agent what Google knows about a site. Search Console today; the other modules in the README's table are planned. One core, two entries: a hosted server (Cloudflare Workers first) and a local program over stdio (`npx sitesignals`). `README.md` is the spec; the decisions behind it are in [sitesignals#1](https://github.com/Performant-Web/sitesignals/issues/1). Org-wide rules are in the [factory](https://github.com/Performant-Web/factory): `PRINCIPLES.md`, `RISK.md`, `DECISIONS.md`.

## Rules

- **The core runs anywhere.** `src/core/` uses web standard APIs only (`fetch`, Web Crypto) and the MCP SDK. No `node:` imports, no Workers APIs, no Hono. `tsconfig.lib.json` builds it without Node or Workers types and a lint rule bans the imports, so a slip fails `npm run check`.
- **Thin pass-through.** A tool that is an API method takes that method's own request fields. Validate fields, fill only the ones left out, return Google's answer as it came. The conveniences (`compare_periods`, `page_history`, `top_movers`) are a few `search_analytics` calls joined; they add arithmetic, never opinions.
- **Every tool takes `siteUrl`, and a site the credential cannot read is refused.** The list is the credential's own (`sites.list`), read through `allowed()` in `src/core/search-console/client.ts`. A new tool goes through it, and a test checks every tool does.
- **Read-only by default.** A tool that changes something at Google is marked `write: true` and refuses to run without `confirm: true`, before anything is sent. One that removes something is also `destructive: true` and is not offered at all unless `ALLOW_WRITES=true`.
- **Hosted, one person per deployment.** Sign-in is GitHub, and exactly `ALLOWED_GITHUB_LOGIN` gets in; empty lets nobody in. A refused login is logged and nothing about it is stored.
- **Nothing person-specific in the repo.** No property, login, account id or namespace id in code or in `wrangler.jsonc`: those are each deployment's secrets. Never commit a secret, a key file or `.dev.vars`.
- **Logs never hold a token or a key.** One JSON line per tool call (tool, parameters, who, time, duration, Google's status), per sign-in and per failure (`"event":"error"`, with where it happened).
- **One module per folder** under `src/core/`, registered in `src/core/index.ts`. Google product names are used only to describe ("for Google Search Console"), never in the project's own names.
- **Boring.** Dependencies: the MCP SDK, Hono, and Cloudflare's OAuth library for the Workers entry. A new one needs its reason in the pull request.
- **Not published.** `package.json` stays `"private": true` until the publishing issue. Do not run `npm publish`.
- **Every code change is high risk** (`.github/labeler.yml`): this holds a Google key and signs people in. Mike approves each pull request.

## Layout

```
src/core/                 what both entries share: web standards only
  google.ts, keys.ts      service-account sign-in (Web Crypto) and authorised calls
  mcp.ts                  the MCP server, tool calls and the log line
  tool.ts, dates.ts       tool and module types, validators, date helpers
  index.ts                loadModules: which modules a deployment has on
  search-console/         client (the API and the site check), tools, compare
src/server/
  app.ts                  the MCP endpoint as a Hono app, the same on every host
  workers.ts              the Cloudflare Workers entry: OAuth provider around app.ts
  signin.ts, pages.ts     consent page and GitHub sign-in (Workers only)
bin/stdio.mjs             the local entry: stdio, reads its settings from the environment
docs/HOSTING.md           what each host needs; turning a deployment off
test/core/, test/server/  Vitest inside workerd; Google and GitHub are answered by the tests
test/stdio.test.mjs       the real program, started by the MCP SDK's client, on Node
wrangler.jsonc            the Workers settings, the same for every deployment
```

## Before you push

`npm run check` runs lint, typecheck, the tests and a dry-run build; CI runs the same. `npm test` builds `dist/core` first, because the stdio tests run the built program. Tests never reach the network: `test/helpers.ts` has the fake `fetch` and a throwaway key, and `test/fixtures/fake-google.mjs` answers for the stdio program.

- A change to a tool needs a test that it passes fields through unchanged and rejects bad ones by Google's field name.
- A new tool needs to be in the per-site refusal test in `test/core/tools.test.ts` (it fails until the tool is listed there).
- A change to sign-in needs a test through `worker.fetch` (`test/server/worker.test.ts`). Its "as deployed" tests go through workerd's own dispatch instead, with the execution context Cloudflare gives; a change to how the entry, the OAuth library and the endpoint are joined needs one there.
- A change to `bin/stdio.mjs` needs a test in `test/stdio.test.mjs`.

Nothing is deployed from GitHub. Deploys are `npx wrangler deploy` by the deployment's owner, or Workers Builds in their own Cloudflare account.
