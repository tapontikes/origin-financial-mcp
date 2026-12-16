const messages = {
  LIVE_NOT_READY: "This live read is not implemented yet. Use explicit demo mode for synthetic data.",
  NOT_SIGNED_IN: "No local Origin session. Run `node dist/cli.js login` in a terminal first.",
  MEMBER_ID_UNKNOWN: "Could not determine the Origin member id. Run `node dist/cli.js login --member-id <id>`.",
  WRITES_DISABLED: "Changes are disabled. Restart the server with --allow-writes to let it edit Origin.",
  UNKNOWN_CATEGORY: "That category id does not exist. Call list_categories for valid ids.",
  REQUEST_NOT_ALLOWED: "This request is outside the reviewed read-only operation list.",
  REAUTH_REQUIRED: "Origin rejected the session. Sign in again through the local authentication flow.",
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
