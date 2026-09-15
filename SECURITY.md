# Security policy

## Current status

The demo is functional. Live authentication and live data mapping are not implemented. No credentials are required or loaded. The internal HTTP transport is a development seam that is not reachable from MCP tools.

## Boundaries

- Read-only describes the code's exposed operations. An underlying Origin session may have write privileges.
- MCP annotations are advisory. Fixed operation selection and reviewed adapters enforce the boundary.
- Any future credential provider must keep secrets outside tool inputs, outputs, logs, and the repository.
- A local agent with broad shell/filesystem permissions could access credentials outside MCP. This server cannot isolate secrets from other processes running as the same user. Use OS permissions or a separate service identity when that threat is relevant.
- Financial data returned through MCP is available to the configured agent/model provider. Local execution does not make subsequent model processing local.
- Merchant and category text can carry prompt injection. Treat these fields as data. The connector does not execute their contents.
- No telemetry, persistent financial cache, public network listener, write tools, or generic HTTP proxy is included.

## Public contributions

Use only handwritten synthetic fixtures. Do not include passwords, access/refresh tokens, cookies, account numbers, personal contact information, tax documents, financial exports, HAR files, browser profiles, or screenshots of accounts. Sanitized network captures can still contain financial data.

`npm run check:public` detects selected patterns and prohibited filenames. It is not a comprehensive DLP scanner. Review staged changes and Git history. `.gitignore` does not remove already committed files.

## Reporting

Never put credentials or private records in a public issue. Once the repository is hosted, use GitHub's **Report a vulnerability** feature if the maintainer has enabled it. If private reporting is unavailable, open an issue asking for a private contact channel without including exploit details or sensitive data.

If a real credential is committed, revoke it first. Removing it from a later commit is insufficient. Assess history, logs, CI artifacts, and forks separately.
