import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { relative, join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const excluded = new Set(['.git', 'node_modules', 'dist', 'coverage']);
function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (excluded.has(entry.name)) return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? walk(path) : entry.isFile() ? [relative(root, path)] : [];
  });
}
let files;
try {
  files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
  }).split('\0').filter(Boolean);
} catch {
  files = walk(root);
}
const patterns = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['JWT-shaped value', /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/],
  ['GitHub credential', /(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['possible SSN', /\b\d{3}-\d{2}-\d{4}\b/],
  ['private workspace path', /\/workspace\/scratch\/|\/root\/\.codex\//],
  ['embedded URL credentials', /https?:\/\/[^\s/]+:[^\s/]+@/]
];
const prohibited = /(?:^|\/)(?:\.env(?:\..+)?|(?:credentials|session|storageState)[^/]*\.json)$|\.(?:har|pem|key|p12|csv|sqlite\d*|db|log)$/i;
const findings = [];
for (const file of new Set(files)) {
  if (prohibited.test(file) && file !== '.env.example') findings.push(`${file}: prohibited filename`);
  let text;
  try { text = readFileSync(join(root, file), 'utf8'); } catch { continue; }
  for (const [label, regex] of patterns) if (regex.test(text)) findings.push(`${file}: ${label}`);
}
if (findings.length) {
  // Do not echo matched contents. A failed check may itself have found a secret.
  console.error(findings.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Public-content check passed for ${new Set(files).size} files. Manual review is still required.`);
}
