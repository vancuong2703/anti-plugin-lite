// Browser-safe Dot Git repository allowlist helpers shared by renderer, settings, and MCP.
export const DOT_GIT_OWNER = 'vancuong2703';
export const DEFAULT_DOT_GIT_REPO = 'vancuong2703/anti-plugin-lite';
export const DOT_GIT_MAILBOX_REPO = 'vancuong2703/dot-gpt-mailbox';

export function isValidDotGitAllowedRepos(raw, owner = DOT_GIT_OWNER) {
  if (typeof raw !== 'string' || raw.length > 1500) return false;
  const repos = raw.split(/[\r\n,]+/).map(x => x.trim()).filter(Boolean);
  return repos.length <= 20 && repos.every(repo => {
    if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) return false;
    const [login, name] = repo.split('/');
    return login.toLowerCase() === owner.toLowerCase() && name !== '.' && name !== '..' &&
      repo.toLowerCase() !== owner.toLowerCase() + '/dot-gpt-mailbox';
  });
}

export function parseDotGitAllowedRepos(raw, owner = DOT_GIT_OWNER) {
  if (!isValidDotGitAllowedRepos(raw, owner)) return [DEFAULT_DOT_GIT_REPO];
  const repos = raw.split(/[\r\n,]+/).map(x => x.trim()).filter(Boolean);
  const seen = new Set();
  const unique = repos.filter(repo => {
    const key = repo.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique.length ? unique : [DEFAULT_DOT_GIT_REPO];
}
