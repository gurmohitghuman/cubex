// Has CI already passed on exactly this code? ci.yml asks before it starts its runners, and skips them when it has.
// The key is the git tree: the same tree is the same files, whatever the commit. A pull request that was up to date
// when it merged leaves the tree its own CI tested on main. A release always tests, whatever this finds (ci.yml).
//
// A run whose Linux and Windows parts all passed leaves an artifact named ci-passed-<tree> (ci.yml, "Note what
// passed"), kept 7 days, so a result older than that is never reused: tests that depend on the date, and changes to
// GitHub's runner images, still meet a fresh run. It counts only when it comes from a finished, successful run of
// ci.yml, on a commit of this very tree, on a branch of this repository, never from a fork.
//
// Any doubt means "test it": an answer that can't be read, a lookup that fails, or "Re-run all jobs", which asks for
// the tests themselves. Usage, in a checkout of the commit: node .github/scripts/ci-tested.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const artifactName = tree => `ci-passed-${tree}`;

// The first usable run among the artifacts of that name: its web address, or null. getRun(id) reads one run.
export async function passedRun(artifacts, getRun, tree) {
  for (const a of artifacts ?? []) {
    const from = a?.workflow_run;
    if (a?.name !== artifactName(tree) || a.expired !== false || !from?.id) continue;
    if (!from.repository_id || from.head_repository_id !== from.repository_id) continue;
    const run = await getRun(from.id);
    if (run?.path === '.github/workflows/ci.yml' && run.status === 'completed' && run.conclusion === 'success'
      && run.head_commit?.tree_id === tree) return run.html_url;
  }
  return null;
}

async function main() {
  const env = process.env;
  const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
  const get = async path => {
    const res = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/actions/${path}`, {
      headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
    return res.json();
  };
  let run = null;
  if (Number(env.GITHUB_RUN_ATTEMPT) > 1) {
    console.log('Re-run: testing again.');
  } else {
    try {
      const { artifacts } = await get(`artifacts?per_page=20&name=${artifactName(tree)}`);
      run = await passedRun(artifacts, id => get(`runs/${id}`), tree);
      console.log(run ? `This exact code (tree ${tree}) passed in ${run}` : `No passed run of tree ${tree}: testing.`);
    } catch (err) {
      console.log(`::warning::Could not look for an earlier run, so testing: ${err.message}`);
    }
  }
  fs.appendFileSync(env.GITHUB_OUTPUT, `tree=${tree}\npassed=${run !== null}\nrun=${run ?? ''}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
