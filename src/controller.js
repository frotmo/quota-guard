export const DEFAULTS = Object.freeze({
  thresholdRemaining: 1000,
  safetyReserve: 1000,
  minIntervalMin: 15,
  maxIntervalActiveMin: 30,
  maxIntervalIdleMin: 90,
  idleAfterMin: 8,
  minRateCreditsPerMin: 0.5,
  emaAlpha: 0.5,
  burstFactor: 1.5,
  sessionBurstThreshold: 2,
  heavyModels: [],
});

export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

export function emaRate(previousRate, deltaCredits, deltaMinutes, alpha = DEFAULTS.emaAlpha) {
  if (!(deltaMinutes > 0)) return previousRate ?? 0;
  const sample = Math.max(0, deltaCredits) / deltaMinutes;
  if (previousRate == null) return sample;
  return alpha * sample + (1 - alpha) * previousRate;
}

// EMA of credits/min over consecutive ledger snapshots. Refills (negative
// deltas) are skipped so an approval/top-up does not distort the burn rate.
export function rateFromHistory(history, { alpha = DEFAULTS.emaAlpha, maxSamples = 4 } = {}) {
  const samples = [];
  for (let i = 1; i < (history || []).length; i++) {
    const prev = history[i - 1];
    const cur = history[i];
    const dtMin = (Date.parse(cur.time) - Date.parse(prev.time)) / 60000;
    if (!(dtMin > 0)) continue;
    const used = prev.effectiveRemainingCredits - cur.effectiveRemainingCredits;
    if (!(used > 0)) continue;
    samples.push(used / dtMin);
  }
  const tail = samples.slice(-maxSamples);
  if (tail.length === 0) return null;
  let rate = tail[0];
  for (let i = 1; i < tail.length; i++) rate = alpha * tail[i] + (1 - alpha) * rate;
  return rate;
}

// Collapses raw heartbeat events into a cheap activity signal.
// Events older than idleAfterMin mean "sessions are idle".
export function activitySignal(events, nowMs, config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  const idleAfterMs = cfg.idleAfterMin * 60000;
  let lastEventMs = -Infinity;
  const sessions = new Set();
  const models = new Set();

  for (const e of events || []) {
    const ts = typeof e.ts === 'number' ? e.ts : Date.parse(e.ts);
    if (!Number.isFinite(ts) || nowMs - ts > idleAfterMs || ts > nowMs + 60000) continue;
    lastEventMs = Math.max(lastEventMs, ts);
    if (e.session) sessions.add(e.session);
    if (e.model) models.add(e.model);
  }

  const active = Number.isFinite(lastEventMs);
  const activeModels = [...models];
  const heavyModelActive = activeModels.some((m) =>
    cfg.heavyModels.some((h) => m.toLowerCase().includes(String(h).toLowerCase())),
  );

  return {
    active,
    lastEventTs: active ? new Date(lastEventMs).toISOString() : null,
    activeSessionCount: sessions.size,
    activeModels,
    heavyModelActive,
    burstSessions: sessions.size >= cfg.sessionBurstThreshold,
  };
}

// Feedback controller: pick the next probe interval so that, at the current
// burn rate, the next probe happens before remaining drops below
// threshold + safetyReserve, clamped by [minInterval, maxInterval(mode)].
export function recommendNextInterval({ remaining, rate, events = [], now = Date.now(), config = {} }) {
  const cfg = { ...DEFAULTS, ...config };
  const nowMs = typeof now === 'number' ? now : Date.parse(now);
  const signal = activitySignal(events, nowMs, cfg);
  const burst = signal.burstSessions || signal.heavyModelActive;

  const baseRate = Math.max(rate ?? 0, cfg.minRateCreditsPerMin);
  const effectiveRate = baseRate * (burst ? cfg.burstFactor : 1);

  const headroom = remaining - cfg.thresholdRemaining - cfg.safetyReserve;
  const etaMin = headroom <= 0 ? 0 : headroom / effectiveRate;

  const mode = signal.active ? 'active' : 'idle';
  const ceiling = mode === 'active' ? cfg.maxIntervalActiveMin : cfg.maxIntervalIdleMin;
  const intervalMin = clamp(etaMin, cfg.minIntervalMin, ceiling);

  return {
    mode,
    intervalMin,
    etaMin,
    headroom,
    effectiveRate,
    burst,
    signal,
  };
}
