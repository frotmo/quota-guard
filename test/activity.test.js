import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendEvent, normalizeEvent, readEvents } from '../src/activity.js';
import { planFromState } from '../src/plan.js';

function tmpFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-guard-'));
  return path.join(dir, 'activity.jsonl');
}

test('normalizeEvent accepts common hook payload shapes', () => {
  const ev = normalizeEvent({ hook_event_name: 'PostToolUse', session_id: 's1', model_name: 'kimi' }, 123);
  assert.deepEqual(ev, { ts: 123, event: 'PostToolUse', session: 's1', model: 'kimi' });
});

test('appendEvent writes JSONL and caps line count', () => {
  const file = tmpFile();
  for (let i = 0; i < 5; i++) appendEvent(file, { ts: 1000 + i, session: 's' + i }, { maxLines: 3 });
  const events = readEvents(file);
  assert.equal(events.length, 3);
  assert.equal(events[0].session, 's2');
  assert.equal(events[2].session, 's4');
});

test('readEvents returns empty array for missing file', () => {
  assert.deepEqual(readEvents(path.join(os.tmpdir(), 'definitely-missing-quota-guard-file')), []);
});

test('planFromState blends ledger history with activity heartbeats', () => {
  const state = {
    thresholdRemainingCredits: 1000,
    scheduler: { rateCreditsPerMin: null },
    history: [
      { time: '2026-01-01T00:00:00Z', effectiveRemainingCredits: 3000 },
      { time: '2026-01-01T00:10:00Z', effectiveRemainingCredits: 2900 }, // 10/min
    ],
  };
  const now = Date.parse('2026-01-01T00:11:00Z');
  const idle = planFromState(state, { now, events: [] });
  assert.equal(idle.mode, 'idle');
  assert.equal(idle.sampledRate, 10);
  assert.equal(idle.intervalMin, 90); // headroom 900 -> eta 90
  const active = planFromState(state, {
    now,
    events: [{ ts: now - 5000, session: 'a', model: 'm' }],
  });
  assert.equal(active.mode, 'active');
  assert.equal(active.intervalMin, 30); // active ceiling
});
