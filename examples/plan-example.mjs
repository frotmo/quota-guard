import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendEvent, planFromState } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const state = JSON.parse(fs.readFileSync(path.join(here, 'state.example.json'), 'utf8'));

const activityFile = path.join(here, 'activity.example.jsonl');
try {
  fs.unlinkSync(activityFile);
} catch {}
const now = Date.parse('2026-01-01T00:26:00Z');
appendEvent(activityFile, { ts: now - 20000, event: 'PostToolUse', session: 's1', model: 'kimi' }, { now });

const plan = planFromState(state, { now, activityFile });
console.log(JSON.stringify({
  mode: plan.mode,
  remaining: plan.remaining,
  sampledRate: plan.sampledRate,
  etaMin: plan.etaMin,
  nextIntervalMin: plan.intervalMin,
  burst: plan.burst,
}, null, 2));
