# Security boundaries

## Current status

Live mode uses a Cognito refresh token copied from your own browser sign-in and stored in a local session file (never in the repository). Write tools (recategorize, notes, review status, rules) are only registered with `--allow-writes`, and every change is recorded in a local journal so it can be reverted. `serve` exposes the MCP server over HTTP behind a required bearer token.

## Boundaries

- Read-only describes the code's exposed operations. An underlying Origin session may have write privileges.
- MCP annotations are advisory. Fixed operation selection and reviewed adapters enforce the boundary.
- Any future credential provider must keep secrets outside tool inputs, outputs, logs, and the repository.
- A local agent with broad shell/filesystem permissions could access credentials outside MCP. This server cannot isolate secrets from other processes running as the same user. Use OS permissions or a separate service identity when that threat is relevant.
- Financial data returned through MCP is available to the configured agent/model provider. Local execution does not make subsequent model processing local.
- Merchant and category text can carry prompt injection. Treat these fields as data. The connector does not execute their contents.
- No telemetry, persistent financial cache or generic HTTP proxy is included. The HTTP mode (`serve`) requires a bearer token on every request. Put it behind a reverse proxy, never directly on the internet, because anyone with that token can read your finances and, with writes on, change categories and rules.
- The change journal (`changes.jsonl`) contains transaction IDs, categories and notes. Keep it next to the session file, outside the repository.

## Public source

Keep credentials, account records, exports, and network captures outside the repository. Sanitized network captures can still contain financial data. `.gitignore` does not remove already committed files.
