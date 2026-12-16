import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";

/**
 * Local session file. Holds the Cognito refresh token copied from the user's own
 * browser sign-in. Lives in the user profile, never in the checkout.
 */
export const sessionSchema = z.object({
  version: z.literal(1),
  refreshToken: z.string().min(20).max(8192),
  username: z.string().max(256).nullable(),
  deviceKey: z.string().max(256).nullable(),
  memberId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullable(),
  signedInAt: z.string().max(40).nullable().optional()   // when `login` stored it; sessions predating this field omit it
}).strict();
export type Session = z.infer<typeof sessionSchema>;

export function sessionPath(): string {
  const override = process.env.ORIGIN_MCP_SESSION_FILE;
  if (override) {
    if (!isAbsolute(override)) throw new Error("ORIGIN_MCP_SESSION_FILE must be an absolute path.");
    return override;
  }
  const base = process.platform === "win32"
    ? process.env.APPDATA ?? join(homedir(), "AppData", "Roaming")
    : process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "origin-readonly-mcp", "session.json");
}

export async function loadSession(): Promise<Session | null> {
  let raw: string;
  try { raw = await readFile(sessionPath(), "utf8"); }
  catch { return null; }
  const parsed = sessionSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}

export async function saveSession(session: Session): Promise<void> {
  const path = sessionPath();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(sessionSchema.parse(session), null, 2), { mode: 0o600 });
  await rename(tmp, path);
}

export async function deleteSession(): Promise<void> {
  await rm(sessionPath(), { force: true });
}
