# Adapter: pku-qoder-quota

A real-world workflow adapter for Qoder (Qoder CN) credits under a university
plan: a monthly seat quota (3000 credits, resets on the 1st) plus an add-on
resource pack that grows by +2000 credits each time a self-service request is
approved (valid for the month). When `effectiveRemaining < 1000`, a request is
filed through the university's self-service portals and verified until it lands.

The operational part lives as an agent workflow (a skill + a scheduled
automation). This directory captures the generic, reusable parts and the policy
that made it survive unattended cron runs.

## Mapping to the contract

- **observe**: query the Qoder app's usage resource (`account.usage`), compute
  `effectiveRemaining = seat.remaining + resourcePack.remaining`.
- **gate**:
  - in-flight check: no request currently in `业务审核` (business review);
  - cooldown: if the last submission is younger than 10 minutes and not yet
    approved, skip (debounce);
  - 7-day rule: if the previous submission was **not** approved (neither pack
    total nor seat total grew versus `approvedBaseline`) and it is within 7
    days, skip. If totals grew (approved), the gate clears immediately.
- **act**: open the request form, fill the human-authored `reasonTemplate`
  verbatim (verified char-for-char), submit, pick the default approver.
- **verify**: poll the "My requests" list with **exponential backoff**
  (`120s -> 240s -> 480s`, at most 3 probes — never second-level polling), then
  re-read `account.usage` and require the pack total to grow by +2000 before
  recording `approved`.
- **rearm**: update `scheduler.nextIntervalMin` from `planFromState` and
  re-arm the automation schedule; keep the fixed schedule as fallback.

## Session/login gates (browser automation)

Two independent portals (request list + application form) are checked per run.
If one is not logged in:

1. pre-check without reading any `input.value`: `hasPwd = count('input[type=password]') > 0`,
   `hasCaptcha = /验证码|滑块|手机令牌|动态口令/.test(bodyText)`;
2. only if both are false, try up to two credential-free steps (re-navigate to
   the entry URL; click a plain navigation `<a>` login link) within ~20s;
3. otherwise — or if still logged out — record `auth_required` and stop. Never
   click login/submit buttons on a page that has a password field, even if the
   browser autofilled it.

## Deployment notes (as run in production)

- **Ledger**: `state.json` in the automation working directory; `schedule-next.mjs`
  imports `planFromState` from this repo plus `activity.jsonl` and writes
  `state.scheduler` at the end of every run.
- **Activity heartbeat**: `hooks/heartbeat.js` is wired to `SessionStart`,
  `UserPromptSubmit`, `PostToolUse`, `Stop` in the host app's `settings.json`
  (`async: true`, timeout 10s). Verified: events arrive with `session` and
  `model` fields (e.g. `DeepSeek-Flash`) and flip the controller to `active`.
- **Re-arming**: the automation calls its scheduler update with
  `everyMs = intervalMin * 60000` and `anchorAt = next run time`; if that call
  fails the previous interval stays in place as fallback.
- **Single-turn budget**: probing backoff (`120s -> 240s -> 480s`, max 3) keeps
  a run under ~15 minutes worst case; typical approval is detected on the first
  probe.

## Why the ledger and prompt are not in this repo

A real `state.json` contains account usage traces and a personal justification
text; those stay private. `examples/state.example.json` shows the schema with
invented numbers. `policy.example.json` shows the tunables.

## Observed timings (single operator, N=12 approvals, Nov–Dec 2026)

- Approval latency: 1–2 minutes typical (one 68-minute outlier).
- So a single backoff probe at `t=2min` is usually sufficient; the 3-probe
  backoff exists for outliers without burning tokens on 30-second polls.
