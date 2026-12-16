import { ConnectorError } from "../errors.js";
import type { CredentialProvider } from "./transport.js";
import { loadSession, saveSession, type Session } from "./session.js";

// Public web-app configuration observed in app.useorigin.com's bundle (NX_PUBLIC_COGNITO_*).
// This is a public client (no secret); it is not a supported integration contract.
export const COGNITO_REGION = "us-east-1";
export const COGNITO_CLIENT_ID = "4esm6guq5l5gvn9nhhqti4psig";
const endpoint = `https://cognito-idp.${COGNITO_REGION}.amazonaws.com/`;
const refreshMarginMs = 120_000;

export type Claims = Record<string, unknown>;

export function decodeJwtClaims(jwt: string): Claims {
  const part = jwt.split(".")[1];
  if (!part) throw new ConnectorError("REAUTH_REQUIRED");
  try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Claims; }
  catch { throw new ConnectorError("REAUTH_REQUIRED"); }
}

/**
 * Mints ID tokens from a stored refresh token (REFRESH_TOKEN_AUTH).
 * Refresh is single-flight per process; rotated refresh tokens are persisted.
 */
export class CognitoCredentialProvider implements CredentialProvider {
  private idToken: string | null = null;
  private expiresAt = 0;
  private inflight: Promise<string> | null = null;
  private session: Session | null = null;

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  /** When a refresh last succeeded (ISO), for status reporting. */
  lastRefreshOkAt: string | null = null;

  async getSession(): Promise<Session> {
    this.session ??= await loadSession();
    if (!this.session) throw new ConnectorError("NOT_SIGNED_IN");
    return this.session;
  }

  /** Re-read the session file on the next call (e.g. after a re-login replaced it). */
  reloadSession(): void { this.session = null; this.invalidate(); }

  async getIdToken(): Promise<string> {
    if (this.idToken && Date.now() < this.expiresAt - refreshMarginMs) return this.idToken;
    this.inflight ??= this.refresh().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  /** Drop the cached ID token, e.g. after the API rejected it. */
  invalidate(): void { this.idToken = null; this.expiresAt = 0; }

  async getClaims(): Promise<Claims> { return decodeJwtClaims(await this.getIdToken()); }

  hasValidToken(): boolean { return !!this.idToken && Date.now() < this.expiresAt; }

  private async refresh(): Promise<string> {
    const session = await this.getSession();
    const authParameters: Record<string, string> = { REFRESH_TOKEN: session.refreshToken };
    if (session.deviceKey) authParameters.DEVICE_KEY = session.deviceKey;
    let response: Response;
    try {
      response = await this.fetcher(endpoint, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
        headers: {
          "Content-Type": "application/x-amz-json-1.1",
          "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth"
        },
        body: JSON.stringify({ AuthFlow: "REFRESH_TOKEN_AUTH", ClientId: COGNITO_CLIENT_ID, AuthParameters: authParameters })
      });
    } catch { throw new ConnectorError("UPSTREAM_ERROR"); }
    const body = await response.json().catch(() => null) as
      { AuthenticationResult?: { IdToken?: string; ExpiresIn?: number; RefreshToken?: string }; __type?: string } | null;
    if (!response.ok) {
      const type = body?.__type ?? "";
      if (/NotAuthorized|UserNotFound|InvalidParameter|PasswordResetRequired/.test(type)) {
        this.session = null;            // a re-login may replace the file: read it again next time, no restart needed
        throw new ConnectorError("REAUTH_REQUIRED");
      }
      if (/TooManyRequests|LimitExceeded/.test(type)) throw new ConnectorError("RATE_LIMITED");
      throw new ConnectorError("UPSTREAM_ERROR");
    }
    const result = body?.AuthenticationResult;
    if (!result?.IdToken || /[\r\n]/.test(result.IdToken)) throw new ConnectorError("REAUTH_REQUIRED");
    const exp = decodeJwtClaims(result.IdToken).exp;
    this.expiresAt = typeof exp === "number" ? exp * 1000 : Date.now() + (result.ExpiresIn ?? 3600) * 1000;
    this.idToken = result.IdToken;
    this.lastRefreshOkAt = new Date().toISOString();
    if (result.RefreshToken && result.RefreshToken !== session.refreshToken) {
      this.session = { ...session, refreshToken: result.RefreshToken };
      await saveSession(this.session);
    }
    return this.idToken;
  }

  /** Remember the member id once discovered so later runs skip discovery. */
  async rememberMemberId(memberId: string): Promise<void> {
    const session = await this.getSession();
    if (session.memberId === memberId) return;
    this.session = { ...session, memberId };
    await saveSession(this.session);
  }
}
