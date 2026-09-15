# Research ledger

Recorded 2026-09-15. These observations came from public app JavaScript inspected during the initial feasibility research. No authenticated request was made. The scaffold does not contain Origin's downloaded bundles, captured responses, tokens, or account data. Bundle URLs are immutable build references that may later disappear.

| Finding | Evidence | Confidence and gap |
| --- | --- | --- |
| Spending client base is `https://api.useorigin.com/spending-member-bff` | [Client construction](https://app.useorigin.com/94995.b5950b59c017928b.js) | Observed in public code; no authenticated validation |
| Transactions are read with GET `/transactions`; summaries and advanced search also exist | [Data client](https://app.useorigin.com/60031.d84c36e3d9d735bb.js) | Method/path observed; GET filter serializer and full paging parameters remain unverified |
| Advanced transaction search uses POST `/transactions/conditions`, with `page` and `page_size` | Same data client | Apparent read operation; deliberately not enabled in the transport |
| Accounts information route is `/accounts-information` | Same data client | Route observed; response schema and pagination unknown |
| Category client reads GET `/subcategories` | Same data client | Method/path observed; hierarchy and budget category relationship unknown |
| Budget summary uses GET `/budget/summary`, with `frequency` and `refDate` | Same data client | Frequency enum and exact date serialization unverified; not yet in operation catalog |
| Request interceptor assigns an ID-token JWT directly to Authorization | [Authentication client](https://app.useorigin.com/55275.68a0940ae63d5f77.js) | Observed code uses the raw JWT, not a presumed Bearer prefix |
| App has Cognito session retrieval and forced token refresh | [Session implementation](https://app.useorigin.com/1986.bcd87043fbe6888d.js) | Exact account-specific flow and refresh lifecycle still require testing |

This is an undocumented interface, not a supported public API contract. Demo domain schemas are designed here; they are not claimed to match Origin's payloads. Record any future authenticated findings without including personal responses in this public ledger.

## Primary references

- [Official MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [MCP SDK 1.30.0 package](https://www.npmjs.com/package/@modelcontextprotocol/sdk/v/1.30.0)
- [SDK version transition announcement](https://blog.modelcontextprotocol.io/posts/sdk-betas-2026-07-28/)
- [OpenClaw MCP configuration](https://docs.openclaw.ai/tools/mcp)
- [Cognito refresh tokens](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-refresh-token.html)
- [Origin MFA documentation](https://support.useorigin.com/hc/en-us/articles/28844470246285-How-to-enable-two-factor-authentication-2FA-for-your-login)
- [Chrome HAR export behavior](https://developer.chrome.com/docs/devtools/network/reference)

Chrome's sanitized HAR export removes selected sensitive headers. It does not make response bodies or financial records safe to publish. Prefer handwritten minimal synthetic fixtures that reproduce schema structure.
