import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, MAX_ATTEMPTS } from '../../ci/rerun-unassigned.mjs';

const ok = { name: 'gates', conclusion: 'success', steps: 8, messages: [] };
const noMachine = { name: 'mutants 2/2', conclusion: 'cancelled', steps: 0, messages: ['The job was not acquired by Runner of type hosted even after multiple attempts'] };
const rerun = (jobs, attempt = 1) => decide({ attempt, jobs }).rerun;

test('jobs that got no machine are run again, up to the cap', () => {
  assert.equal(rerun([ok, noMachine]), true);
  assert.equal(rerun([ok, noMachine], MAX_ATTEMPTS - 1), true);
  assert.equal(rerun([ok, noMachine], MAX_ATTEMPTS), false);
});

test('a run in which anything else went wrong is left as it is, also next to a job without a machine', () => {
  for (const conclusion of ['failure', 'timed_out', 'startup_failure', 'action_required', null]) assert.equal(rerun([noMachine, { ...ok, conclusion }]), false, String(conclusion));
  assert.equal(rerun([noMachine, { ...noMachine, messages: [] }]), false, 'cancelled in the queue, by a person or a newer push');
  assert.equal(rerun([noMachine, { ...noMachine, steps: 4 }]), false, 'cancelled while it ran');
});

test('nothing to do when every job passed or was skipped', () => assert.equal(rerun([ok, { ...ok, conclusion: 'skipped' }]), false));
