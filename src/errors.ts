const messages = {
  LIVE_NOT_READY: "This live read is not implemented yet. Use explicit demo mode for synthetic data.",
  NOT_SIGNED_IN: "No Origin session is stored. Ask the user to sign in to Origin again (`node dist/cli.js login`, or scripts/relogin-server.sh for a hosted server).",
  MEMBER_ID_UNKNOWN: "Could not determine the Origin member id. Run `node dist/cli.js login --member-id <id>`.",
  WRITES_DISABLED: "Changes are disabled. Restart the server with --allow-writes to let it edit Origin.",
  UNKNOWN_GROUP: "No category group has that name for this kind. Groups are listed in get_budget_summary (expense) or by omitting groupName.",
  UNKNOWN_CATEGORY: "That category id does not exist. Call list_categories for valid ids.",
  REQUEST_NOT_ALLOWED: "This request is outside the reviewed read-only operation list.",
  REAUTH_REQUIRED: "The Origin sign-in has expired or was revoked. Ask the user to sign in to Origin again (`node dist/cli.js login`, or scripts/relogin-server.sh for a hosted server). No changes were made.",
  RATE_LIMITED: "Origin limited requests. Try again later.",
  UPSTREAM_ERROR: "Origin could not complete this request.",
  INVALID_RESPONSE: "Origin returned an unsupported response. No data was returned.",
  RESPONSE_TOO_LARGE: "The response exceeds the local size limit. Narrow the query.",
  INTERNAL_ERROR: "The request failed. No upstream details or credentials were returned."
} as const;

export type ErrorCode = keyof typeof messages;

export class ConnectorError extends Error {
  constructor(readonly code: ErrorCode, readonly httpStatus?: number) {
    super(messages[code]);
    this.name = "ConnectorError";
  }
}

export function publicError(error: unknown) {
  const code = error instanceof ConnectorError ? error.code : "INTERNAL_ERROR";
  return { code, message: messages[code] };
}
