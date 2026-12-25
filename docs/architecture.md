# Architecture

`quota-guard` splits a quota guardian into four small layers. Only the first
two have code here today; adapters are documented contracts plus one reference
workflow.

```
┌──────────────────────────────────────────────────────────────────┐
│ 1. Activity heartbeat (hooks/heartbeat.js -> activity.jsonl)     │
│    UserPromptSubmit / PostToolUse / Stop  ->  {ts, session, model}│
└──────────────────────────┬───────────────────────────────────────┘
                           │ cheap, zero-LLM-token events
┌──────────────────────────▼───────────────────────────────────────┐
│ 2. Controller (src/controller.js, src/plan.js)                   │
│    rate EMA + activity mode + burst -> clamp(eta, Tmin, Tmax)    │
└──────────────────────────┬───────────────────────────────────────┘
                           │ nextIntervalMin
┌──────────────────────────▼───────────────────────────────────────┐
│ 3. Ledger + scheduler (state.json: history, scheduler, gates)    │
└──────────────────────────┬───────────────────────────────────────┘
                           │ probe / gate / act / verify
┌──────────────────────────▼───────────────────────────────────────┐
│ 4. Adapter (observability + remediation, e.g. PKU Qoder quota)   │
└──────────────────────────────────────────────────────────────────┘
```

## Ledger (`state.json`)

See `examples/state.example.json`.

- `thresholdRemainingCredits`: remediation trigger (`B_floor`)
- `reasonTemplate`: human-authored justification used by remediation
- `scheduler`: last controller output (`mode`, `nextIntervalMin`,
  `rateCreditsPerMin`, `computedAt`)
- `lastSubmission`: snapshot at last remediation, `approvedBaseline` for gates
- `history[]` (capped at 200): `time` (ISO UTC), `quotaUsed`, `quotaTotal`,
  `remainingCredits`, `resourcePackUsed`, `resourcePackTotal`,
  `effectiveRemainingCredits`, `action` (`none` | `auth_required` | `submitted`
  | `approved`), `note`

`appendHistory` in `src/state.js` enforces the 200-entry cap.

## Adapter contract

An adapter is the only place that knows about a specific provider.

```js
observe(ctx) -> {
  quotaUsed, quotaTotal, remainingCredits,
  resourcePackUsed, resourcePackTotal, effectiveRemainingCredits
}

gate(state, observation) -> { allow: boolean, reason: string }
// e.g. skip if an in-flight request exists, cooldown after submit,
// "last request wasn't approved and < 7 days" rule

act(state, reason) -> { submittedAt, snapshot }
// perform remediation; must be idempotent-safe and auditable

verify(submission) -> { approved, approvedAt, newBaseline }
// authoritative re-read (not page text alone) before declaring success

rearm(nextIntervalMin) -> void
// update the host scheduler (cron everyMs / one-shot at) after planning
```

Rules for adapters:

1. **Cheap observe**: probing must be the lightest call the provider offers.
2. **Conservative gates**: when in doubt do nothing and record `auth_required`
   or `none` with a reason.
3. **Authoritative verification**: confirm balance change through the same
   metered API used for observation, never a UI success toast alone.
4. **Fail-open hooks, fail-closed actions**: activity hooks never block the
   host session; remediation never guesses.
5. **No credential proxying**: see the safety boundary below.

## Safety boundary (remediation adapters)

These are hard constraints for browser-driven portals, derived from running this
in production:

- Never read, type, or submit passwords / tokens / OTPs / QR logins. If the
  page contains `input[type="password"]` (even hidden), the adapter must not
  click any login/submit control and must bail out to `auth_required`.
- No CAPTCHA/slider/2FA bypass attempts.
- Stay in the background: never raise or focus the user's browser window.
- Open tabs are disposable; never leave tabs behind.
- Record `auth_required` and stop instead of waiting on a human in unattended
  runs.

## Scheduler integration

At the end of every guard run (whatever the outcome), the automation runs the
controller and re-arms its own schedule:

```
plan = planFromState(state, { activityFile })       // reads event heartbeats
state.scheduler = { mode, nextIntervalMin, rateCreditsPerMin, computedAt }
// host automation: update recurring schedule
//   kind=every, everyMs = nextIntervalMin * 60000, anchorAt = now + interval
```

Design notes from production use (Qoder CN automations + `settings.json`
lifecycle hooks):

- The recurring schedule keeps firing even if a re-arm call fails, so the
  previous interval is the fallback — the automation never goes silent.
- Setting `anchorAt = now + interval` makes the next run land exactly after the
  computed interval rather than at the next phase of an old anchor.
- Hooks (`SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop`) are wired
  with `async: true` and a ~10s timeout; runs are fail-open (exit 0) so they
  never block a host session. Observed payload fields (`session`/`session_id`,
  `model`/`model_name`, `hook_event_name`) are normalized in
  `src/activity.js`.
- Wake-on-event (shortening an already-sleeping schedule when a prompt arrives)
  is still open: currently a fresh heartbeat only affects the next interval
  computed at the next run.
