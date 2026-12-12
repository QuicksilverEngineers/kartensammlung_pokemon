// Committet geänderte Dateien über die GitHub-API (GraphQL createCommitOnBranch).
// Solche Commits signiert GitHub selbst – sie erscheinen auf GitHub als „Verified“,
// anders als ein `git commit` + `git push` innerhalb einer Action.
//
// Aufruf (in einer GitHub Action):
//   node scripts/commit-signed.mjs "Commit-Nachricht" datei1 datei2 …
// Benötigt: GITHUB_TOKEN (mit contents: write), GITHUB_REPOSITORY, GITHUB_REF_NAME.
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const token = process.env.GITHUB_TOKEN;
const repo = process.env.GITHUB_REPOSITORY;
const branch = process.env.GITHUB_REF_NAME;
const [message, ...files] = process.argv.slice(2);
if (!token || !repo || !branch || !message || !files.length) {
  console.error('Aufruf: node scripts/commit-signed.mjs "Nachricht" datei… (GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_REF_NAME nötig)');
  process.exit(1);
}

// Nur Dateien übernehmen, die sich gegenüber dem ausgecheckten Stand geändert haben (oder neu sind)
const changed = files.filter(f => {
  try { execFileSync('git', ['diff', '--quiet', 'HEAD', '--', f]); } catch { return true; }
  try { execFileSync('git', ['ls-files', '--error-unmatch', f], { stdio: 'ignore' }); return false; } catch { return true; }
});
if (!changed.length) { console.log('Keine Änderungen.'); process.exit(0); }

async function gql(query, variables) {
  const r = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errors) throw new Error(JSON.stringify(j.errors || j).slice(0, 500) || `HTTP ${r.status}`);
  return j.data;
}

const [owner, name] = repo.split('/');
const additions = await Promise.all(changed.map(async path => ({ path, contents: (await readFile(path)).toString('base64') })));

for (let attempt = 1; attempt <= 4; attempt++) {
  // Aktuellen Stand des Branches holen: hat inzwischen ein anderer Lauf committet,
  // setzen wir darauf auf (unsere Dateien ersetzen die dortigen Fassungen).
  const head = (await gql(
    'query($o:String!,$n:String!,$r:String!){repository(owner:$o,name:$n){ref(qualifiedName:$r){target{oid}}}}',
    { o: owner, n: name, r: `refs/heads/${branch}` },
  )).repository.ref.target.oid;
  try {
    const res = await gql(
      'mutation($i:CreateCommitOnBranchInput!){createCommitOnBranch(input:$i){commit{oid url}}}',
      { i: { branch: { repositoryNameWithOwner: repo, branchName: branch }, message: { headline: message }, expectedHeadOid: head, fileChanges: { additions } } },
    );
    console.log(`Signierter Commit: ${res.createCommitOnBranch.commit.url} (${changed.join(', ')})`);
    process.exit(0);
  } catch (e) {
    console.log(`Versuch ${attempt} fehlgeschlagen: ${e.message}`);
    await new Promise(res => setTimeout(res, 3000 * attempt));
  }
}
process.exit(1);
