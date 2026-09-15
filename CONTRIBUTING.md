# Contributing

Use Node.js 24. Install with `npm ci`, then run `npm run check`.

Before a pull request:

1. Use synthetic data only. Do not submit network captures or user exports.
2. Keep changes read-only. New operations need a reviewed route, method, parameter schema, and evidence of read semantics.
3. Add upstream mappers separately from MCP tools. Project fields explicitly and test against secret-bearing unexpected fields.
4. Add tests for the actual risk: paging completeness, date boundaries, authentication errors, or credential exposure.
5. Update the research ledger when an undocumented assumption is verified or disproven.
6. Run `npm run check` and review `git diff --cached` before committing.

Do not report demo results as authenticated Origin tests. Live tests are local, opt-in, and must not run in pull-request CI. Do not copy Origin's minified bundles into the project. MIT applies to this project's original code, not to third-party software or trademarks.
