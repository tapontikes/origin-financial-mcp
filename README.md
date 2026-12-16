# Origin Read-only MCP

An **unofficial**, local MCP server scaffold for reading Origin Financial data from OpenClaw and other MCP clients.

**Status: live read-only integration implemented (unofficial, pending verification against a real account with `probe`), plus a synthetic demo.** This project is not affiliated with or endorsed by Origin Financial. It does not provide investment advice.

## Quick start

Requires Node.js 24 and npm. After extracting or cloning this repository:

```sh
npm ci
npm run build
node dist/cli.js --demo
```

The last command waits for an MCP client on stdin. It is not an interactive chat. The demo contains handwritten January 2026 examples, including pending purchases and transfers. Every financial result is labeled `synthetic-demo`.

There are no credentials to configure. The default mode is `live`, which reports `LIVE_NOT_READY` for financial reads. This prevents an omitted configuration from silently returning fictional finances.

## Live setup

```sh
npm ci && npm run build
node dist/cli.js login     # follow the prompts: run a snippet in DevTools on app.useorigin.com, paste the result
node dist/cli.js probe     # checks every endpoint; prints response *shapes* only, never values
```

`login` stores a Cognito refresh token from your own browser session in `%APPDATA%\origin-readonly-mcp\session.json` (or `~/.config/...`; override with `ORIGIN_MCP_SESSION_FILE`). The server mints short-lived ID tokens from it and never sees your password. If Origin rotates the refresh token, the new one is saved. `logout` deletes the file. Sessions eventually expire, so run `login` again when `get_connection_status` reports `invalid`.

Run the server with `node dist/cli.js` (live is the default, read-only). Add `--allow-writes` to expose `update_transactions` (recategorize and mark reviewed, returns previous categories for undo) and `create_category_rule`. Live-only read tools: `list_transactions_to_review`, `get_merchant_category_history`, `list_rules`, `list_change_history`.

Every change is written to a local journal (`changes.jsonl` next to the session file) before it is sent and again after, grouped by batch with an optional note. After a disconnect, a new session can call `list_change_history` to see what was done, and `revert_changes` to undo a batch. Revert skips transactions edited again since then unless `force` is set. Rate-limited requests (HTTP 429) are retried with backoff. Origin also runs an official MCP server at `https://mcp.useorigin.com/mcp`. Prefer it once it is enabled for your account.

## Connect OpenClaw

Build first. Replace `/absolute/path/to/origin-readonly-mcp` with your checkout path on the machine running OpenClaw:

```sh
openclaw mcp add origin-readonly-demo \
  --command node \
  --arg dist/cli.js \
  --arg --demo \
  --cwd /absolute/path/to/origin-readonly-mcp
openclaw mcp doctor origin-readonly-demo --probe
```

Ask: “Using the Origin demo, list posted transactions for January 2026.” The probe verifies the MCP process, not an Origin login. This command follows [OpenClaw's MCP documentation](https://docs.openclaw.ai/tools/mcp). If your installed version differs, use its Settings → MCP screen with command `node`, arguments `dist/cli.js --demo`, and the checkout directory.

Other MCP clients can adapt [examples/mcp-client.json](examples/mcp-client.json). Use `node` directly for the server process so npm progress messages do not interfere with stdio.

## Tools

| Tool | Inputs | Result |
| --- | --- | --- |
| `list_accounts` | None | Account aliases, types, signed balances |
| `list_transactions` | Required inclusive dates; optional account, category, status, page, page size | One page and pagination metadata |
| `list_categories` | None | Category IDs and labels |
| `get_budget_summary` | optional `month` (default: this month) | Each budgeted category by name with planned, spent, remaining, % used and last month; totals incl. unbudgeted spending, income, planned savings; per-group spending |
| `get_connection_status` | None | Sign-in state, when the session was created, last successful refresh |
| `get_spending_breakdown` (live) | dates, `groupBy` category / merchant / group / account, `kind` expense / income | Totals with share, count and change vs the previous period (whole months compare to whole months, month-to-date to the same days last month) |
| `list_transactions_to_review`, `get_merchant_category_history`, `list_rules`, `list_change_history` (live) | | The review backlog, per-merchant category patterns, existing rules, the change journal |

With `--allow-writes`: `update_transactions`, `create_category_rule`, `delete_category_rule`, `revert_changes`, `create_category` (custom expense/income category, optionally in a named group; returns the existing one instead of duplicating; revert archives it), and `recategorize_matching`, which fixes past transactions matching a merchant or description (rules only affect new ones). It previews by default, changes nothing without `apply: true`, skips transfers and hand-edited transactions unless asked, and journals every change so `revert_changes` can undo it.

Categories created in the Origin app work immediately: a category id the server has not seen makes it re-read Origin's list before refusing.

Amounts use decimal **strings of integer minor units**, a currency code, and fraction digits, plus a readable `text` such as `"-$52.00"`. USD `"-5200"` with `fractionDigits: 2` is a $52.00 outflow. Budget and spending-breakdown amounts are positive for money spent. Account liabilities are negative. The demo's balance snapshots are independent of its short transaction sample. See [the tool contract](docs/tool-contract.md).

## What works

- MCP initialization, discovery, structured results, input validation, and stdio transport.
- Demo filtering, bounded paging, explicit transfer/pending status, and synthetic budget summaries.
- Strict output schemas and fixed, credential-free public error messages.
- An internal HTTP transport seam with fixed GET operations, redirect refusal, a timeout, and a streamed response limit. The server does not invoke it.
- A design and roadmap for implementing live access.

## HTTP mode (behind an MCP hub)

`origin-readonly-mcp serve` speaks streamable HTTP instead of stdio, for running in a container behind an MCP hub or reverse proxy. It is not meant to face the internet directly.

- Every request must carry `Authorization: Bearer $ORIGIN_MCP_HTTP_TOKEN` (32+ characters, compared in constant time). `GET /healthz` is the only unauthenticated path.
- Stateless: each POST to `/mcp` gets a fresh MCP server over one shared Origin sign-in.
- `ORIGIN_MCP_HTTP_HOST` (default `127.0.0.1`), `ORIGIN_MCP_HTTP_PORT` (`8080`), `ORIGIN_MCP_SESSION_FILE`, `ORIGIN_MCP_JOURNAL_FILE`, `ORIGIN_MCP_ALLOW_WRITES=1`.
- The `Dockerfile` builds a non-root image that runs `serve`, keeping the session and the change journal in `/data`. Mount `/data` from a directory only you can read, and don't publish the port; let the proxy reach it over a private network.

Run `login` on your own machine, then copy `session.json` into the server's `/data`, or use `scripts/relogin-server.sh [ssh-host]`, which signs in, sends the session over ssh and keeps no local copy. The server re-reads the file on its next request, so no restart is needed. It checks the sign-in at start and every 6 hours, logs failures, and reports the state on `/healthz`; when the session has expired, tools return an error telling the agent to ask for a re-login.

## Boundaries

No password capture, HAR upload or browser-session scraping is included. Authentication must be completed outside the model's tool inputs. Write tools exist only with `--allow-writes`, and every write is journaled and can be reverted. An Origin session token itself is not limited to reading.

## Design

- [Architecture and decisions](docs/design.md)
- [Tool contract](docs/tool-contract.md)
- [Research evidence and unknowns](docs/research.md)
- [Implementation milestones](docs/roadmap.md)
- [Security boundaries](SECURITY.md)

The repository is public. Never commit session tokens, financial exports, browser profiles, or network captures.

The source uses the MIT license. `private: true` in `package.json` prevents accidental npm publication and does not prevent a public GitHub repository.
