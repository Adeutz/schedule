// The page's own files on GitHub, read and written from his phone with the
// token only his view holds (draft.json's 'pay': {repo, token, committer}):
// his pay entries, and his answers to the schedule draft. Each file is JSON
// (an encrypted box); `sha` is GitHub's id for the version read, so a write
// never overwrites one made meanwhile (it fails, and is tried again).

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const url = (edit, file) => `https://api.github.com/repos/${edit.repo}/contents/${file}`;
const headers = edit => ({ Authorization: `Bearer ${edit.token}`, Accept: 'application/vnd.github+json',
                           'X-GitHub-Api-Version': '2022-11-28' });

// What his phone reads from GitHub is also kept where the page's offline
// copies are (sw.js's cache, under the page's own address for the file), so
// in airplane mode the page has the newest he saw: his pay entries, his
// pay's earlier versions, the schedule (Alex, Dec 18: what-ifs offline)
const OFFLINE_CACHE = 'schedule-v1';    // sw.js's CACHE
function keepOffline(file, data) {
  try {
    if (!self.caches) return;
    const where = new URL(file, location.href).href;
    caches.open(OFFLINE_CACHE)
      .then(cache => cache.put(where, new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })))
      .catch(() => {});
  } catch {}
}

// No answer at all (no signal, airplane mode), not GitHub saying no
export const unreachable = e => !(e instanceof GitHubError);

function refused(status) {
  return new GitHubError(status, `GitHub refused the page's token (${status}): it may have run out. Make a new one `
    + "and put it in config.json as 'schedule_page_pay_token'");
}

// {data, sha} as GitHub has it now (not the page's copy, which can be a minute behind); null if none yet
export async function readFile(edit, file) {
  const response = await fetch(url(edit, file), { headers: headers(edit), cache: 'no-store' });
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) throw refused(response.status);
  if (!response.ok) throw new GitHubError(response.status, `GitHub said ${response.status}`);
  const body = await response.json();
  const data = JSON.parse(atob(body.content.replace(/\s/g, '')));
  keepOffline(file, data);
  return { data, sha: body.sha };
}

// A file's newest content as GitHub has it, any size (raw), or null if none:
// how his phone reads the schedule, so what the notifier just put up shows at
// once — the page's own copy follows a minute or two later (Dec 16)
// Asked with the last copy's ETag, GitHub answers 304 when nothing changed —
// no download (the schedule files are ~700 KB) and no use of the token's
// hourly allowance — so looking every few seconds costs next to nothing.
const rawCopies = new Map();            // file -> {etag, data}
export async function readRaw(edit, file) {
  const copy = rawCopies.get(file);
  const ask = { ...headers(edit), Accept: 'application/vnd.github.raw' };
  if (copy) ask['If-None-Match'] = copy.etag;
  const response = await fetch(url(edit, file), { headers: ask, cache: 'no-store' });
  if (response.status === 304 && copy) return copy.data;
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) throw refused(response.status);
  if (!response.ok) throw new GitHubError(response.status, `GitHub said ${response.status}`);
  const data = await response.json();
  const etag = response.headers.get('ETag');
  if (etag) rawCopies.set(file, { etag, data });
  keepOffline(file, data);
  return data;
}

// Saves `data` over the version read (sha; null for a new file). Throws
// GitHubError: 409 or 422 when the file changed meanwhile
export async function writeFile(edit, file, data, sha, message = 'Update') {
  const body = { message, content: btoa(JSON.stringify(data)), committer: edit.committer };
  if (sha) body.sha = sha;
  const response = await fetch(url(edit, file), { method: 'PUT', headers: headers(edit), body: JSON.stringify(body) });
  if (response.status === 401 || response.status === 403) throw refused(response.status);
  if (!response.ok) throw new GitHubError(response.status, `GitHub said ${response.status}`);
  keepOffline(file, data);              // what he just saved is what airplane mode shows
}

// Read, change, write — once more if the file changed meanwhile. change(data
// or null) returns what to save.
export async function update(edit, file, change, message) {
  for (let attempt = 0; ; attempt++) {
    const got = await readFile(edit, file);
    const next = await change(got ? got.data : null);
    try {
      await writeFile(edit, file, next, got && got.sha, message);
      return next;
    } catch (e) {
      if (attempt === 0 && (e.status === 409 || e.status === 422)) continue;
      throw e;
    }
  }
}
