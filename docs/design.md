# Design: local read-only Origin MCP

Status: proposed live design, with a working demo scaffold. Evidence reviewed on 2026-09-15.

## Goal and scope

Give a single user bounded access to their own financial records through a local MCP process. Start with accounts, transactions, categories, and monthly budgets. Keep the MCP contract stable when undocumented upstream routes change.

Do not include trading, transfers, account edits, budget edits, category edits, the Origin AI advisor, automatic bank refresh triggers, or financial advice. Portfolio holdings and net-worth history require separate research after the first milestone.

## Components

```mermaid
flowchart TD
  Client["OpenClaw or MCP client"] --> Server["MCP tools and schemas"]
  Server --> Demo["Synthetic demo adapter"]
  Server --> Live["Origin adapter: not implemented"]
  Live -.-> Mapper["Validated response projection"]
  Mapper -.-> Transport["Fixed read operations"]
  Transport -.-> Origin["Origin API"]
  Credentials["Local credential provider: planned"] -.-> Transport
```

Solid lines describe the running scaffold. Dashed lines describe the planned live integration. `OriginReadTransport` exists as an isolated, tested seam. No server tool currently instantiates it.

| Decision | Reason | Tradeoff |
| --- | --- | --- |
| TypeScript, Node 24, official MCP SDK 1.x | Typed tools and a stable, published SDK line | Revisit SDK 2.x after a deliberate compatibility review |
| Local stdio only | No inbound listener or hosted credential store | Run the process beside OpenClaw |
| Adapter interface | Isolate demo and changing Origin contracts | Live schemas must be written separately |
| Explicit demo selection | Prevent fictional results from appearing to be live finances | Unconfigured mode returns an error |
| Fixed operation catalog | No model-selected host, URL, method, or auth header | New operations require code review |
| Money in minor-unit strings | Preserve integer precision without JSON BigInt | Clients must honor currency fraction digits |
| One page per tool call | Bound latency, payloads, and account-data exposure | Callers must follow pagination |
| No npm publication automation | Avoid shipping an unverified connector by accident | Publication is a later release task |

## Request lifecycle

1. MCP validates an exact input schema, including dates, status, and page bounds.
2. The adapter selects a known operation and translates only verified parameters.
3. The credential provider supplies an ID token directly to the transport.
4. The transport makes an allowed request to the fixed Origin host.
5. The adapter validates the upstream schema and projects only approved fields.
6. MCP validates the normalized output and returns provenance and pagination metadata.

Steps 3–5 are not wired for live access. Never pass raw upstream JSON directly to a tool result. Add mappers with explicit fields rather than spreading upstream objects. Unknown fields may contain personal data that the tool does not need.

## Authentication design

Use a separate local CLI sign-in flow. The first live milestone can validate a short-lived session in a private developer environment. The public release should not require users to paste tokens into prompts, command arguments, repository files, or issues.

Preferred storage is the operating system credential store. If a headless Linux deployment needs a file fallback, require a user-owned absolute path outside the checkout, a private parent directory, owner-only permissions, atomic writes, and explicit local configuration. Decide and test the fallback before implementing it. The scaffold reads and writes no credentials.

Use the app's actual identity flow after verification. Public code indicates Cognito and ID-token authorization, but does not establish the enabled refresh grant, refresh lifetime, rotation policy, device binding, or MFA cadence. Do not hardcode public app-client identifiers as if they were a supported integration contract.

Refresh should be single-flight within one process. Keep one owner per refresh credential until cross-process locking is implemented. On an authentication failure, allow at most one verified refresh-and-retry attempt. Distinguish MFA/relogin from transient errors. Never disable MFA or try to bypass sign-in challenges.

Authentication operations may use POST. They belong to a separate, narrowly scoped authentication client and must never become generic MCP tools.

## Read-only enforcement

MCP annotations describe behavior to clients. They do not enforce security. Enforcement comes from tool exposure, the adapter, and the transport's fixed operation catalog.

The scaffold permits only three internal GET paths. A read-only advanced search POST was observed in the public app, but is deliberately absent. Add it only after reviewing its exact route and body schema. Do not add a blanket POST allowance. Do not expose a generic `request`, `fetch`, or credential tool.

Redirects are refused to avoid forwarding the authorization header elsewhere. Unknown operations and query keys fail before credential access. The transport bounds response bytes while reading, rather than trusting Content-Length. Upstream bodies, headers, URLs, and exception messages are never included in public errors.

## Data correctness and freshness

- Keep source IDs for deduplication, with no full account or routing numbers.
- Preserve account currency and precision. Never combine currencies implicitly.
- Confirm Origin's amount signs per account type before mapping inflows and liabilities.
- Keep transfers separate from income and expenses. Keep pending transactions separate from posted transactions.
- The demo defaults to posted transactions and preserves transfers as labeled records.
- Dates are inclusive calendar dates. Verify Origin's timezone and boundary behavior before translating dates.
- `fetchedAt` is retrieval time. `upstreamAsOf` is the provider's actual freshness timestamp, or null if unknown.
- Account `balanceAsOf` is independent of response retrieval time.
- Do not infer completeness from a short page. Confirm totals or the upstream pagination signal.
- Do not silently return cached or partial results as complete. No persistent cache exists in the scaffold.

## Operational design

Start with request timeouts and no automatic retries, as implemented in the internal transport. Before live release, add a process-wide concurrency limit and bounded 429/5xx retries. Honor verified Retry-After values with a cap. Do not retry an authentication challenge indefinitely.

Any future logs must use fixed error codes and aggregate timings. Never log payloads, account IDs, merchant names, tokens, or authorization headers. Stdout belongs exclusively to MCP during server operation. Do not add telemetry by default.

Future remote hosting would require a separate design for authentication, user isolation, HTTPS, Origin credential ownership, and authorization. It is outside this repository's initial scope.
