# Problem: Costly-Observation Budget Guard

## 1. Setting

An agentic AI platform exposes a finite credit budget `B(t)` (for example a
monthly seat quota plus one-off add-on resource packs). Work is executed by one
or more coding-agent sessions. Consumption

```
r(t) = -dB/dt >= 0
```

is a bursty, on/off stochastic process driven by user prompts and by agent
tool-use loops. Long autonomous stretches with **no new user prompts** are
normal (a user batch-prompts and walks away). The budget is only observable via
a metered API call (a *probe*), and each probe itself costs `c` tokens/credits.

Remediation `R` (e.g. submitting a quota top-up request in a self-service
portal) should start before the budget drops below a floor `B_floor` (the
"threshold"). Remediation has lead time `l` (approval) and adds `Delta` credits.
If the crossing is missed, agents stall at zero balance until someone notices.

## 2. Signals

- **Sample history**: `h_i = (t_i, B_i)` from probes. Always stale: the last
  sample is `T_{k}` minutes old when the next probe runs.
- **Activity heartbeat** `a(t)`: cheap lifecycle hook events (`UserPromptSubmit`,
  `PostToolUse`, `Stop`) carrying session id and model name. Recording them
  costs **no LLM tokens**. They define:

  - `mode = active` if any event is younger than `idleAfterMin`;
  - `burst` if active session count `>= sessionBurstThreshold` or a configured
    heavy-burn model (e.g. a cheap-but-verbose long-context model) is active.

## 3. Objective

Choose probe times `t_1 < t_2 < ...` (gaps `T_k`) to minimize

```
J = E[ c * N + L * (time spent below B_floor undetected) ]
```

subject to `T_min <= T_k <= T_max`:

- `T_min` bounds probe cost itself (each automation run costs tokens);
- `T_max` bounds exposure to a regime change (a burst starting while idle).

This is a stochastic optimal inspection / periodic-review problem with costly
observations and a bursty (compound) demand process; it is the formal cousin of
inventory control with expensive reviews.

## 4. Reference controller (two timescales)

Slow loop (per probe / end of automation run):

```
r_hat       = EMA((B_{i-1} - B_i) / (t_i - t_{i-1}))   // skip refills (negative)
mode        = heartbeat fresh ? active : idle
burst       = activeSessions >= sessionBurstThreshold || heavyModelActive
r_eff       = max(r_hat, r_min) * (burst ? burstFactor : 1)
headroom    = B - B_floor - safetyReserve
eta         = headroom <= 0 ? 0 : headroom / r_eff      // time-to-action
T_next      = clamp(eta, T_min, T_max(mode))
```

Defaults (`src/controller.js`):

| parameter | default | meaning |
|---|---|---|
| `thresholdRemaining` (`B_floor`) | 1000 | remediation trigger |
| `safetyReserve` | 1000 | credits kept as reaction margin before `B_floor` |
| `minIntervalMin` (`T_min`) | 15 | probe-cost floor |
| `maxIntervalActiveMin` | 30 | ceiling while sessions are hot |
| `maxIntervalIdleMin` | 90 | ceiling while idle (silent-death guard) |
| `idleAfterMin` | 8 | heartbeat staleness = idle |
| `minRateCreditsPerMin` | 0.5 | floor on the rate estimate |
| `emaAlpha` | 0.5 | EMA smoothing |
| `burstFactor` | 1.5 | rate inflation under burst / heavy model |
| `sessionBurstThreshold` | 2 | concurrent sessions that count as burst |
| `heavyModels` | `[]` | substrings of models to treat as heavy burners |

Fast loop (batch approval polling, adapter-specific): instead of second-level
polling after an action, probe with exponential backoff
(`120s -> 240s -> 480s`, max 3 probes), then hand off to the next scheduled
run. See `adapters/pku-qoder-quota/`.

## 5. Open problems

1. **`T_max` vs silent death.** During a burst `r` can be 10–100x the sampled
   `r_hat`. A long idle sleep followed by a prompt burst can burn the whole
   reserve before the next probe. How large can `T_max(idle)` be before the
   expected exposure loss exceeds probe savings? Needs burst-distribution data.
2. **Wake-on-event.** A prompt arriving after a long idle sleep should shorten
   an already-scheduled sleep. Today the guard is woken only by its scheduler.
   Options: external one-shot scheduler re-arming, a lightweight headless
   observer, provider-side telemetry/webhooks. Not solved here.
3. **Change-point rate estimation.** EMA lags regime changes. Bayesian or
   change-point filters over the (idle/burst) hidden state may dominate EMA.
4. **Activity coverage.** Not every host exposes lifecycle hooks. Fallback
   proxies (process stats, session logs, local DB tails) need validation, and
   the hook payload contracts need documenting per host.
5. **Calibration & benchmark.** There is no public dataset of agent burn traces
   (prompt timestamps, tool loops, model ids, credit snapshots). A small open
   benchmark would let policies be compared on the same objective `J`.
6. **Remediation safety.** Auto-acting on portals or billing APIs involves
   credential and consent boundaries (see `adapters/README.md`). We need safe,
   auditable policy primitives, not just automation.
