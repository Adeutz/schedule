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
  return { data: JSON.parse(atob(body.content.replace(/\s/g, ''))), sha: body.sha };
}

// A file's newest content as GitHub has it, any size (raw), or null if none:
// how his phone reads the schedule, so what the notifier just put up shows at
// once — the page's own copy follows a minute or two later (Dec 16)
export async function readRaw(edit, file) {
  const response = await fetch(url(edit, file), { headers: { ...headers(edit), Accept: 'application/vnd.github.raw' },
                                                  cache: 'no-store' });
  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) throw refused(response.status);
  if (!response.ok) throw new GitHubError(response.status, `GitHub said ${response.status}`);
  return response.json();
}

// Saves `data` over the version read (sha; null for a new file). Throws
// GitHubError: 409 or 422 when the file changed meanwhile
export async function writeFile(edit, file, data, sha, message = 'Update') {
  const body = { message, content: btoa(JSON.stringify(data)), committer: edit.committer };
  if (sha) body.sha = sha;
  const response = await fetch(url(edit, file), { method: 'PUT', headers: headers(edit), body: JSON.stringify(body) });
  if (response.status === 401 || response.status === 403) throw refused(response.status);
  if (!response.ok) throw new GitHubError(response.status, `GitHub said ${response.status}`);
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
