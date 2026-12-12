# sitesignals

Every signal Google has about your site, in your AI agent.

Search Console today; Google Analytics 4, CrUX and PageSpeed next; Merchant Center and Postmaster when someone needs them. One MCP server, hosted by you, that runs anywhere JavaScript runs.

> The local servers die when you close the terminal. The hosted ones hold your data. This one is yours and always on.

## Why another one

There is no official Search Console MCP server from Google, and the community ones come in two kinds. Local servers (`uvx` or `npx` on your laptop) stop when the terminal closes, so they don't work from claude.ai, your phone or a scheduled agent. Hosted services keep running but route your traffic data through someone else's server and someone else's Google app.

sitesignals is the third option: deploy it once under your own account with your own credentials. Nothing passes through a third party. It is always on, it works from every client, and it costs nothing on the free tiers.

## Try it

Local, for Claude Desktop, Claude Code, Cursor or Codex:

```
npx sitesignals
```

Hosted, on Cloudflare Workers (free tier is plenty):

```
git clone https://github.com/Performant-Web/sitesignals
cd sitesignals && npm ci
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY   # paste the JSON key
npx wrangler deploy
```

Then paste the Worker URL into your client as a remote MCP server. Node, Bun, Deno, Vercel, Netlify and Lambda each need one entry file; see `docs/HOSTING.md`.

## Setup in Google (five minutes, once)

1. Create a service account in a Google Cloud project and download its JSON key.
2. Enable the APIs you will use (Search Console API now; Analytics Data API, Chrome UX Report API and PageSpeed Insights API when you turn those modules on).
3. Add the service account's email as a user on each Search Console property (Settings → Users and permissions) and each GA4 property.

The key is the only secret. It never leaves your deployment.

## Modules

Enable with `MODULES=search-console,ga4,crux` (default: `search-console`).

| Module | What your agent can ask | Status |
|---|---|---|
| `search-console` | queries, pages, countries, devices, dates; index status of any URL; sitemaps (list, submit) | v1 |
| `ga4` | sessions, users, conversions, landing pages, any GA4 report | planned |
| `crux` | real-user Core Web Vitals for a URL or origin | planned |
| `pagespeed` | Lighthouse scores and field data for a URL | planned |
| `merchant` | product status and disapprovals in Merchant Center (for shops) | when needed |
| `postmaster` | domain email reputation and spam rate (for sites that send mail) | when needed |

Every tool passes the API's own parameters through, so the agent decides at run time what it wants (dimensions, filters, date range, search type, fresh vs final data). A few conveniences sit on top: `compare_periods`, `page_history`, `top_movers`.

Not planned: Business Profile (needs a Google approval process), Ads (needs a developer token), the Indexing API (Google limits it to job-posting and live-event pages).

## How it is built

- TypeScript against Web standard APIs only (`fetch`, Web Crypto for the service-account token). No Node-only modules, which is what makes it run on Workers, Node, Bun, Deno and the serverless hosts alike.
- [Hono](https://hono.dev) for the HTTP layer, one adapter per host.
- Two entry points, one core: `bin/stdio.mjs` for `npx`, `src/server/` for hosting.
- Read-only by default. The only write tools (`sitemaps.submit`) are off unless `ALLOW_WRITES=true`.

## Contributing

Issues and pull requests are welcome. Keep it boring: no new dependency without a reason in the PR, Web standards over Node-specific code, one module per folder.

## License

MIT. Built by [Performant](https://performantweb.com), who use it for their own sites. Google, Search Console, Google Analytics and Chrome are trademarks of Google LLC; this project is not affiliated with or endorsed by Google.
