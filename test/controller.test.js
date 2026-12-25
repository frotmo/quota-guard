import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS,
  activitySignal,
  clamp,
  emaRate,
  rateFromHistory,
  recommendNextInterval,
} from '../src/controller.js';

const MIN = 60000;

test('clamp bounds values', () => {
  assert.equal(clamp(5, 15, 30), 15);
  assert.equal(clamp(100, 15, 30), 30);
  assert.equal(clamp(20, 15, 30), 20);
});

test('emaRate bootstraps then blends', () => {
  assert.equal(emaRate(null, 100, 10, 0.5), 10);
  assert.equal(emaRate(10, 200, 10, 0.5), 15);
  assert.equal(emaRate(15, 0, 0, 0.5), 15);
});

test('rateFromHistory ignores refills and out-of-order samples', () => {
  const history = [
    { time: '2026-01-01T00:00:00Z', effectiveRemainingCredits: 2000 },
    { time: '2026-01-01T00:10:00Z', effectiveRemainingCredits: 1800 }, // 20/min
    { time: '2026-01-01T00:20:00Z', effectiveRemainingCredits: 3800 }, // refill -> skipped
    { time: '2026-01-01T00:30:00Z', effectiveRemainingCredits: 3600 }, // 20/min
  ];
  const rate = rateFromHistory(history, { alpha: 0.5 });
  assert.equal(rate, 20);
  assert.equal(rateFromHistory([]), null);
  assert.equal(rateFromHistory([history[0]]), null);
});

test('activitySignal is idle without fresh events', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const sig = activitySignal(
    [{ ts: new Date(now - 40 * MIN).toISOString(), session: 's1', model: 'x' }],
    now,
  );
  assert.equal(sig.active, false);
  assert.equal(sig.activeSessionCount, 0);
});

test('activitySignal detects fresh, burst and heavy-model activity', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const events = [
    { ts: now - 2 * MIN, event: 'PostToolUse', session: 'a', model: 'kimi-k2' },
    { ts: now - 1 * MIN, event: 'PostToolUse', session: 'b', model: 'glm-4' },
  ];
  const sig = activitySignal(events, now, { heavyModels: ['kimi'] });
  assert.equal(sig.active, true);
  assert.equal(sig.activeSessionCount, 2);
  assert.equal(sig.heavyModelActive, true);
  assert.equal(sig.burstSessions, true);
});

test('controller floors at minInterval when headroom is thin', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const rec = recommendNextInterval({
    remaining: 2500, // headroom = 500 at defaults (1000 threshold + 1000 reserve)
    rate: 100,
    events: [],
    now,
  });
  assert.equal(rec.mode, 'idle');
  assert.equal(rec.intervalMin, DEFAULTS.minIntervalMin);
});

test('controller caps idle mode at maxIntervalIdle even with tiny rate', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const rec = recommendNextInterval({ remaining: 50000, rate: 0, events: [], now });
  assert.equal(rec.mode, 'idle');
  assert.equal(rec.intervalMin, DEFAULTS.maxIntervalIdleMin);
});

test('controller caps active mode at maxIntervalActive', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const rec = recommendNextInterval({
    remaining: 50000,
    rate: 5,
    events: [{ ts: now - 30000, session: 's1', model: 'm' }],
    now,
  });
  assert.equal(rec.mode, 'active');
  assert.equal(rec.intervalMin, DEFAULTS.maxIntervalActiveMin);
});

test('controller follows ETA inside the clamp window', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const rec = recommendNextInterval({
    remaining: 1000 + 1000 + 200 * 20, // headroom 4000
    rate: 20,
    events: [],
    now,
  });
  // eta = 200 min -> clamped to idle ceiling; active drops it to 30
  assert.equal(rec.intervalMin, DEFAULTS.maxIntervalIdleMin);
  assert.equal(rec.etaMin, 200);
});

test('burst and heavy model inflate effective rate', () => {
  const now = Date.parse('2026-01-01T01:00:00Z');
  const quiet = recommendNextInterval({
    remaining: 1000 + 1000 + 1000 * 10,
    rate: 10,
    events: [],
    now,
  });
  const burst = recommendNextInterval({
    remaining: 1000 + 1000 + 1000 * 10,
    rate: 10,
    events: [
      { ts: now - 60000, session: 's1', model: 'kimi' },
      { ts: now - 30000, session: 's2', model: 'x' },
    ],
    now,
    config: { heavyModels: ['kimi'], maxIntervalActiveMin: 600 },
  });
  assert.equal(quiet.effectiveRate, 10);
  assert.equal(burst.effectiveRate, 15);
  assert.equal(burst.burst, true);
  assert.ok(burst.etaMin < quiet.etaMin);
});
