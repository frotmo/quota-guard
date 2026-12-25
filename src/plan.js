import { rateFromHistory, recommendNextInterval } from './controller.js';
import { readEvents } from './activity.js';

// End-of-run helper: compute the recommended next interval from the ledger
// history plus recent activity heartbeats.
export function planFromState(state, { now = Date.now(), activityFile, events, config = {} } = {}) {
  const hist = state.history || [];
  const last = hist[hist.length - 1];
  if (!last) throw new Error('state.history is empty; need at least one snapshot');
  const ev = events ?? (activityFile ? readEvents(activityFile) : []);
  const sampledRate = rateFromHistory(hist);
  const rate = sampledRate ?? state.scheduler?.rateCreditsPerMin ?? null;
  const rec = recommendNextInterval({
    remaining: last.effectiveRemainingCredits,
    rate,
    events: ev,
    now,
    config,
  });
  return {
    ...rec,
    sampledRate,
    remaining: last.effectiveRemainingCredits,
    threshold: (config.thresholdRemaining ?? 1000),
  };
}
