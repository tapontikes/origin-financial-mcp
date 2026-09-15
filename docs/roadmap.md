# Implementation plan

## 0. Scaffold — implemented

- Five tools with strict input/output contracts.
- Explicit synthetic demo and fail-closed live adapter.
- Fixed-origin GET transport seam, never exposed as a generic tool.
- MCP integration tests, privacy checks, CI, and contribution guidance.

## 1. Authenticated feasibility — next

Work locally in a private development environment. Do not upload a raw HAR or session into this repository.

1. Sign in using the user's normal supported login method.
2. Observe read requests for accounts, transactions, categories, and budgets.
3. Record field definitions and paging/filter semantics without retaining personal values.
4. Validate one transaction page against the app, including signs and pending status.
5. Observe expiry and verify the supported refresh flow, MFA, and relogin behavior.

Exit criteria: known authentication lifecycle, verified read semantics, and synthetic contract fixtures. A successful request with a copied short-lived token is evidence for a prototype, not proof of unattended reliability.

## 2. First live slice

Implement the credential provider and `list_accounts` plus `list_transactions` first. Add strict upstream schemas and explicit projection. Validate all pages against known counts, with no duplicates or missing date boundaries. Keep categories and budgets returning `LIVE_NOT_READY` until individually verified.

Exit criteria: real local reads match the UI, no raw upstream response reaches MCP, and expired/revoked credentials fail with a clear safe error.

## 3. Complete five-tool MVP

Implement category hierarchy and budget month mapping. Add single-flight refresh, bounded retry behavior, process-wide rate limits, and actual upstream health checks that remain distinct from local configuration status. Document data freshness and any account coverage limits.

Exit criteria: restart and refresh tests pass, all tool contracts are supported, and synthetic fixtures cover pending/posted transitions, transfers, refunds, missing categories, multiple currencies, and partial responses.

## 4. Public live release

Review only original connector source and synthetic fixtures. Enable GitHub secret scanning/push protection where available. Review dependencies and the complete Git history. Confirm repository ownership and security reporting settings. Exercise clean installation on Node 24 on supported platforms. Select a package namespace before removing `private: true`. Add remote package/release publishing only as a separate task.

## Rough effort

Assuming a standard reusable authentication flow: 1–2 engineering days for the first live prototype and 3–5 days total for reliable personal use. These estimates exclude a maintained multi-user service. MFA, device binding, upstream schema differences, or session restrictions can increase the effort. Authentication feasibility is the decision point.
