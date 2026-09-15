const messages = {
  LIVE_NOT_READY: "Live Origin access is not implemented. Use explicit demo mode for synthetic data.",
  REQUEST_NOT_ALLOWED: "This request is outside the reviewed read-only operation list.",
  REAUTH_REQUIRED: "Origin rejected the session. Sign in again through the local authentication flow.",
  RATE_LIMITED: "Origin limited requests. Try again later.",
  UPSTREAM_ERROR: "Origin could not complete this read request.",
  INVALID_RESPONSE: "Origin returned an unsupported response. No data was returned.",
  RESPONSE_TOO_LARGE: "The response exceeds the local size limit. Narrow the query.",
  INTERNAL_ERROR: "The request failed. No upstream details or credentials were returned."
} as const;

export type ErrorCode = keyof typeof messages;

export class ConnectorError extends Error {
  constructor(readonly code: ErrorCode) {
    super(messages[code]);
    this.name = "ConnectorError";
  }
}

export function publicError(error: unknown) {
  const code = error instanceof ConnectorError ? error.code : "INTERNAL_ERROR";
  return { code, message: messages[code] };
}
