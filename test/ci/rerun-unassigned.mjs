#!/usr/bin/env node
// Runs the jobs of a CI macOS run again when GitHub had no machine for them ("not acquired by Runner of type hosted"): such a job is cancelled before its first step
// and turns the whole run red though nothing was tested. Called by .github/workflows/rerun-unassigned.yml when a run ends.
//
//   node test/ci/rerun-unassigned.mjs <run id> [--dry-run]      GITHUB_REPOSITORY and GH_TOKEN, through the gh CLI
//
// Nothing is run again when any job failed, timed out or was cancelled by a person or by a newer push: "re-run failed jobs" would repeat those too, and a red result
// stays red until someone looks at it.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** A run's attempts, the first included: then it stays red, and a person decides. */
export const MAX_ATTEMPTS = 6;
const NO_RUNNER = /not acquired by Runner/i;
const FINE = ['success', 'skipped', 'neutral'];

/**
 * @param {{attempt: number, jobs: Array<{name: string, conclusion: string|null, steps: number, messages: string[]}>}} run  `messages`: the annotations of a job
 * @returns {{rerun: boolean, reason: string}}
 */
export function decide({ attempt, jobs }) {
  const bad = jobs.filter((j) => !FINE.includes(j.conclusion ?? ''));
  if (!bad.length) return { rerun: false, reason: 'every job passed' };
  const real = bad.filter((j) => j.conclusion !== 'cancelled' || j.steps > 0 || !j.messages.some((m) => NO_RUNNER.test(m)));
  if (real.length) return { rerun: false, reason: `not for want of a machine: ${real.map((j) => `${j.name} (${j.conclusion})`).join(', ')}` };
  const names = bad.map((j) => j.name).join(', ');
  if (attempt >= MAX_ATTEMPTS) return { rerun: false, reason: `no machine for ${names} in ${attempt} attempts, the most this makes` };
  return { rerun: true, reason: `no machine for ${names} (attempt ${attempt} of ${MAX_ATTEMPTS})` };
}

/** @param {string[]} args */
const gh = (...args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8' });

function main() {
  const id = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  if (!/^\d+$/.test(id ?? '') || !repo) throw new Error('usage: GITHUB_REPOSITORY=owner/name node test/ci/rerun-unassigned.mjs <run id> [--dry-run]');
  const run = JSON.parse(gh(`repos/${repo}/actions/runs/${id}`));
  if (run.status !== 'completed') { console.log(`run ${id} is ${run.status}: nothing to decide`); return; }
  const jobs = JSON.parse(gh(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`)).jobs.map((/** @type {any} */ j) => ({
    name: j.name, conclusion: j.conclusion, steps: j.steps.length,
    messages: j.conclusion === 'cancelled' ? JSON.parse(gh(`repos/${repo}/check-runs/${j.id}/annotations`)).map((/** @type {any} */ a) => a.message) : [],
  }));
  const { rerun, reason } = decide({ attempt: run.run_attempt, jobs });
  console.log(`${rerun ? 'RUN AGAIN' : 'LEFT AS IT IS'}: ${reason}`);
  if (rerun && !process.argv.includes('--dry-run')) gh('-X', 'POST', `repos/${repo}/actions/runs/${id}/rerun-failed-jobs`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
