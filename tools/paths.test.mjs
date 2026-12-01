import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildFlowView } from './flow-model.mjs';
import { applyPathSummaries } from './flow-summary.mjs';
import { matchGlob } from './paths.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('globs match entries and ignore generated trees', () => {
  assert.equal(matchGlob('src/jobs/vendorMessageJob.js', 'src/jobs/*Job.js'), true);
  assert.equal(matchGlob('src/generated/noise.js', 'src/generated/**'), true);
  assert.equal(matchGlob('src/lib/threadIngest.js', 'src/generated/**'), false);
});

test('fixture path forks on the new inquiry branch and does not call a model', () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-v2-'));
  execFileSync(process.execPath, [path.join(repoRoot, 'fixtures/flow-v2/generate.mjs'), dest], {
    stdio: 'ignore',
  });
  const head = execFileSync('git', ['-C', dest, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const view = buildFlowView({ root: dest, baseRev: 'main', headSha: head });
  assert.equal(view.modelCalls, 0);
  const inbound = view.paths.find((row) => String(row.subtitle).includes('/webhook-listeners/nylas/notifications'));
  assert.ok(inbound, 'webhook entry is a path');
  assert.equal(inbound.title, 'Inbound email → Tripleseat lead');
  assert.ok(inbound.changedSteps >= 5);
  assert.equal(inbound.forks, 1);
  const chip = inbound.items.find((item) => item.type === 'chip');
  assert.ok(chip.count >= 3);
  assert.match(chip.names, /receiveNotification/);
  assert.match(chip.names, /execute/);
  const fork = inbound.items.find((item) => item.type === 'fork');
  assert.match(fork.oldGuard, /isInquiryWithoutEmail/);
  assert.match(fork.newGuard, /classifierVerdict === InquiryMessageTypes\.inquiry/);
  const fresh = inbound.steps.find((step) => step.name === 'freshFormInquiryFor');
  assert.equal(fresh.forkPoint, true);
  assert.ok(fresh.adds > 0);
  assert.match(fresh.now, /New branch: classifierVerdict === InquiryMessageTypes\.inquiry/);
  assert.ok(inbound.steps.some((step) => step.llm && step.name === 'process'));
  const draft = inbound.steps.find((step) => step.name === 'draftEmail');
  assert.ok(draft);
  assert.ok(draft.tags.some((tag) => tag.label.includes('email_draft')));
  assert.ok(inbound.steps.some((step) => step.tags.some((tag) => tag.label === 'input changed')));
  assert.ok(inbound.steps.some((step) => step.tags.some((tag) => tag.label === 'flag now true')));
  assert.ok(inbound.steps.some((step) => step.name === 'schedulerNewEventEmail' && step.status === 'deleted'));

  const quiet = view.paths.find((row) => row.note && row.note.includes('enqueuers not traced'));
  assert.ok(quiet);
  const chore = view.paths.find((row) => row.group === 'cli');
  assert.match(chore.note, /dry run/);
  assert.equal(view.tests.hidden, true);
  assert.equal(view.tests.files, 2);
  assert.ok(!view.paths.some((row) => String(row.id).includes('noise')));

  const store = new Map();
  let calls = 0;
  applyPathSummaries(view, head, {
    summarize() {
      calls += 1;
      return { title: 'named by hook' };
    },
  }, store);
  assert.equal(calls, view.paths.length);
  applyPathSummaries(view, head, {
    summarize() {
      calls += 1;
      return { title: 'again' };
    },
  }, store);
  assert.equal(calls, view.paths.length);
  fs.rmSync(dest, { recursive: true, force: true });
});
