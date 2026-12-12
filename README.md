# search-console-mcp

A small Cloudflare Worker that does two things for **one Search Console property**:

1. **An MCP server for Claude.** Add it to Claude as a custom connector and Claude can query the property's search numbers, check a page's index status and read its sitemaps.
2. **A daily pull into git.** Once a day it writes the property's numbers as CSV files into a repo you choose, so scripts and agents read files instead of calling the API.

One deployment is one person and one property. Someone else gets their own deployment, in their own Cloudflare account, from this same code with no code change: [Set up your own deployment](#set-up-your-own-deployment).

## The tools

Each tool is a Search Console API method and takes that method's own request fields.

| Tool | API method | What it does |
|---|---|---|
| `search_analytics` | `searchanalytics.query` | Clicks, impressions, CTR and position by date, query, page, country, device or search appearance, with filters and paging |
| `inspect_url` | `urlInspection.index.inspect` | Index status, canonical, last crawl and rich results of one URL |
| `sitemaps_list` | `sitemaps.list` | The submitted sitemaps |
| `sitemaps_get` | `sitemaps.get` | One sitemap's status |
| `sitemaps_submit` | `sitemaps.submit` | Submits a sitemap. Refused without `confirm: true` |
| `sitemaps_delete` | `sitemaps.delete` | Removes a sitemap from the list. Refused without `confirm: true` |
| `site_info` | `sites.get` | The property and the permission level the Worker has on it |

- **The property is fixed** by the deployment's `SITE_URL`. No tool takes a site, so a deployment cannot be pointed at another property.
- **Read-only by default.** The service account is added to the property as a Restricted user, which can only read. The two write tools also need `confirm: true`, and Google refuses them until the service account is made a Full user.
- **What the API cannot do**, stated in the tool descriptions so Claude knows:
  - Search Console keeps about 16 months of data.
  - Queries asked by very few people are withheld, so rows by query add up to less than the totals.
  - URL inspection is limited to about 2,000 a day per property.
  - "Request indexing" is not in the API; it exists only in the Search Console website.

## Who can use it

- **Claude signs in to the Worker.** The Worker is its own OAuth server (Cloudflare's `workers-oauth-provider`): dynamic client registration, client ID metadata documents, PKCE, one-hour access tokens with refresh. It only signs in Claude (`claude.ai`) and apps on your own computer, such as Claude Code.
- **You sign in with GitHub**, and only the one login in `ALLOWED_GITHUB_LOGIN` gets in. Any other login is refused and logged; nothing about it is stored. The GitHub token is used once to read your login and is not kept.
- **The Worker signs in to Google** as a service account whose key is a Worker secret.
- **Logs.** Every tool call writes one line to Workers Logs: the tool, its parameters, the GitHub login, the time, how long it took and Google's status. Tokens and keys are never logged.

## The files

When `DATA_REPO` is set, the Worker's cron writes into that repo under `search-console/<property>/daily/<YYYY-MM-DD>/`, as one pull request a day that it merges itself:

| File | Rows |
|---|---|
| `totals.csv` | The property's clicks, impressions, CTR and position for the day |
| `pages.csv` | The same by page (top 1,000) |
| `queries.csv` | By query (top 1,000) |
| `page-query.csv` | By page and query (top 1,000) |
| `devices.csv`, `countries.csv` | By device and by country |
| `sitemaps.json` | Google's list of the submitted sitemaps, as it came |
| `sitemap-urls.csv` | The URLs in those sitemaps, read from the site |
| `inspections.csv` | Index status of a rotating sample of those URLs (20 a day by default) |

- **Two-day lag.** Search Console's numbers settle about two days later, so the folder written on the 12th is for the 10th. Each run also writes the day before again, in case its numbers settled late.
- **Web search only**, and only settled numbers (`dataState: final`).
- **A day with nothing** still gets a folder: files with only a header, and a `totals.csv` row of zeros.
- **The sitemap and inspection files are from the day of the run**, not the day the folder is named for; `inspections.csv` has an `inspected_at` column.
- **Backfill.** In the hours it is not doing the daily pull, the cron fetches older days Google has numbers for and the repo has no folder for, six a run, newest first, until none are left (Google keeps 16 months). Then it stops asking. To run the backfill again, delete the `pull:backfill` key from the deployment's KV namespace.
- **Not written here:** one file per page (`pages/<slug>.csv`), one per query (`queries/<hash>.csv`) and `summary/latest.json`. Those are built from the daily files by a script that runs where git is cheap, because rewriting hundreds of history files a day does not fit a Worker's limits.

The pull is sized for the **Workers Free plan**: at most 50 outgoing requests and 10 ms of CPU per run. On a paid plan you can raise `INSPECT_PER_DAY`, `BACKFILL_DAYS_PER_RUN` and `ROW_LIMIT` in your environment's `vars`.

## Set up your own deployment

About 20 minutes. You need a Cloudflare account, a Google account that owns the Search Console property, and a GitHub account. Nothing secret goes into the repo or into a chat: you type or paste each secret into your own terminal.

1. **Google: a service account.**
   1. In the [Google Cloud console](https://console.cloud.google.com/), create a project.
   2. Enable the **Google Search Console API** for it.
   3. Create a service account (no roles needed), then create a **JSON key** for it. Keep the file on your computer.
2. **Search Console: let it read.** Property → Settings → Users and permissions → Add user: the service account's email (it ends in `iam.gserviceaccount.com`), permission **Restricted**.
3. **An environment for you.** In `wrangler.jsonc`, copy the `mike` block under `env`, name it (for example `sam`), and set `SITE_URL` (as Search Console names the property: `sc-domain:example.com` or `https://example.com/`) and `ALLOWED_GITHUB_LOGIN` (your GitHub login). Set `DATA_REPO` to `""` unless you want the daily pull (step 7). Your Worker will be called `search-console-mcp-sam`, at `https://search-console-mcp-sam.<your-subdomain>.workers.dev`; your subdomain is on the Workers & Pages overview in the Cloudflare dashboard.
4. **GitHub: an OAuth App for the sign-in.** GitHub → Settings → Developer settings → OAuth Apps → New. Homepage URL: your Worker's address. Authorization callback URL: your Worker's address followed by `/callback`. Create it, then generate a client secret.
5. **The secrets.** Signed in to your Cloudflare account (`npx wrangler login`), run each of these and paste the value when asked. The first one offers to create the Worker: say yes.
   ```sh
   npx wrangler secret put GOOGLE_SA_KEY --env sam          # the whole JSON key file's contents
   npx wrangler secret put GITHUB_CLIENT_ID --env sam
   npx wrangler secret put GITHUB_CLIENT_SECRET --env sam
   ```
6. **Deploy.**
   ```sh
   npx wrangler deploy --env sam
   ```
   The first deploy creates your KV namespace and writes its id into `wrangler.jsonc`. Commit that line: it is what keeps later deploys on the same namespace. Then delete the JSON key file from your computer, or store it somewhere safe.
7. **Optional: the daily pull.**
   1. Create a GitHub App (Settings → Developer settings → GitHub Apps → New): no webhook, repository permissions **Contents: Read and write** and **Pull requests: Read and write**, nothing else. Install it on the one repo the files should go to. Generate a private key (a `.pem` file) and note the App ID.
   2. In your environment set `DATA_REPO` to `owner/repo` and `DATA_APP_ID` to the App ID.
   3. `npx wrangler secret put DATA_APP_PRIVATE_KEY --env sam` and paste the `.pem` file's contents, then deploy again.
   4. The first files arrive at the next `PULL_HOUR_UTC` (default 11:00 UTC), and the backfill starts at the next hour. Each run logs one line starting `{"event":"pull"`.
8. **Add it to Claude.** In Claude: Settings → Connectors → Add custom connector, with your Worker's address followed by `/mcp`. Claude opens the sign-in page; continue with GitHub. In Claude Code: `claude mcp add --transport http search-console https://<your-worker>/mcp`.

Check it worked: ask Claude "what property does the Search Console connector read, and with what permission?" It should call `site_info` and answer with your property and `siteRestrictedUser`.

## Turn everything off

- **Sign everyone out:** delete every key in the deployment's KV namespace (Cloudflare dashboard → Storage & Databases → KV). Every token, grant and registered client is gone; Claude has to sign in again. Deleting the keys also makes the backfill check for missing days again.
- **Cut the Worker off from Google:** remove the service account from the property's users in Search Console, or delete its key in Google Cloud.
- **Cut off the sign-in:** rotate the OAuth App's client secret on GitHub and `wrangler secret put GITHUB_CLIENT_SECRET` again.
- **Stop the pull:** set `DATA_REPO` to `""` and deploy, or uninstall the GitHub App from the repo.

## Develop

Node 22 or newer.

```sh
npm ci
npm run check    # lint, typecheck, the tests, and a dry-run build
npm run dev      # the Worker on http://localhost:8787 (needs a .dev.vars with the three secrets)
```

The tests run inside workerd, the runtime Cloudflare runs. Google and GitHub are answered by the tests, so they need no account and no network. Rules for changes are in [AGENTS.md](AGENTS.md).

## Deploy

Nothing is deployed from GitHub Actions, and no Cloudflare credential is stored in GitHub. Either run `npx wrangler deploy --env <name>` yourself, or connect the repo to Workers Builds in your own Cloudflare account with the deploy command `npx wrangler deploy --env <name>`.
