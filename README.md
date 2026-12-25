# quota-guard

**Adaptive budget watchdog for agentic AI quotas** — burn-rate-aware probing,
cheap local activity heartbeats, and safe auto-remediation adapters.

中文简介：面向 AI 编程智能体额度（credits / tokens）的守卫框架。用「余额采样 + 本地活动心跳 + 燃烧率反馈」动态决定下一次探测间隔（指数退避、上下限保护），在额度跌破阈值前触发自动补救（如提交追加额度申请），并保持凭据安全边界。

> Status: **v0.1 reference design + controller, running in production** (one
> operator, Qoder CN + university portal). The controller, activity hook,
> tests, adapter contract, and schedule re-arming loop are usable today;
> wake-on-event bridging and policy calibration are open work. Contributions and
> burn-trace data are very welcome — see [Open problems](#open-problems).

## The problem in one minute

Agentic coding tools burn credits in bursts: a batch of prompts followed by
long autonomous tool loops, with no new user prompts while the burn continues.
A fixed-interval cron guard has to choose between:

- **short interval** → token/credit waste on probes when you are idle;
- **long interval** → silent death: the budget hits zero before the next probe,
  and agents stall.

Existing tools either track usage (dashboards), enforce caps at request time
(gateways/SDKs), or poll on a fixed timer. None of them schedule the next probe
from observed burn rate + cheap activity signals + provider-specific gates, and
almost none perform the remediation loop end to end.

We formalize this as a *costly-observation budget guard* (a cousin of optimal
inspection / periodic review with expensive reviews). The full model, objective
`J = E[c·N + L·exposure]`, and open problems are in
[docs/problem.md](docs/problem.md).

## Prior art (surveyed 2026-12)

| Area | Project | What it does | Gap vs this problem |
|---|---|---|---|
| Quota guard for Antigravity | [Yaraill/antigravity-quota-guard](https://github.com/Yaraill/antigravity-quota-guard) | zero-dep lifecycle hooks, quota autopsy, config audit | telemetry/rules only; no adaptive probing, no remediation |
| Reset watchdog for Codex | [thinkingjimmy/codex-reset-watchdog](https://github.com/thinkingjimmy/codex-reset-watchdog) | watches public reset signals via automation | signal-driven, not burn-rate driven |
| Usage watchdog for Claude Code | [shou-dev19/claude-usage-watchdog](https://github.com/shou-dev19/claude-usage-watchdog) | fixed 30-min poll, resumes session after reset | fixed interval; no top-up action |
| Usage watchdog for Claude Code | [AspySs/usage-watchdog](https://github.com/AspySs/usage-watchdog) | stops session at plan-limit thresholds, wakes after reset | fixed thresholds; no top-up |
| Quota dashboards | [Thomas97460/quota-tracker](https://github.com/Thomas97460/quota-tracker), [duggal1/agent-budget](https://github.com/duggal1/agent-budget), [sshnaidm/spenda](https://github.com/sshnaidm/spenda) | local usage tracking, cost caps | observability/enforcement, not an external guard |
| Gateway quota guards | [Mortal520/cpa-xai-quota-guard](https://github.com/Mortal520/cpa-xai-quota-guard), [valentine-89/codex-quota-guard-mcp](https://github.com/valentine-89/codex-quota-guard-mcp) | rate-limit disable/recover at the proxy | needs traffic through the proxy; no portal remediation |
| Adaptive polling (non-LLM) | [nktrjsk/silent-link-watchdog](https://github.com/nktrjsk/silent-link-watchdog) | adaptive polling for eSIM balance (low balance, spike, outage) | fixed domain rules; no hook/model signal, no action |
| Adaptive health checks | [daniel-ldg/periodic-check](https://github.com/daniel-ldg/periodic-check) | adjusts health-check interval by health state | no probe cost model or remediation |
| Theory | optimal inspection / periodic review | scheduling inspections under costly observations | no engineering implementation found |

Our contribution: combine (a) burn-rate feedback from a ledger, (b) cheap
activity heartbeats from lifecycle hooks, (c) exponential-backoff verification
after an action, and (d) a conservative auto-remediation loop with explicit
security boundaries — demonstrated by a real adapter
([PKU Qoder quota](adapters/pku-qoder-quota/)).

## Architecture

```
activity hooks (UserPromptSubmit / PostToolUse / Stop)
        │  zero-LLM-token JSONL heartbeats
        ▼
controller: EMA burn rate + activity mode + burst signal
        │  T = clamp(eta, T_min, T_max(mode))
        ▼
ledger state.json ──► adapter: observe → gate → act → verify
        ▲
        └──────────── rearm scheduler with nextIntervalMin
```

Details: [docs/architecture.md](docs/architecture.md).

### Controller

```
r_hat    = EMA((remaining_{i-1} - remaining_i) / dt_min)   // refills skipped
mode     = fresh heartbeat ? "active" : "idle"
burst    = activeSessions >= sessionBurstThreshold || heavyModelActive
r_eff    = max(r_hat, r_min) * (burst ? burstFactor : 1)
headroom = remaining - threshold - safetyReserve
eta      = headroom <= 0 ? 0 : headroom / r_eff
T_next   = clamp(eta, T_min, T_max(mode))                  // minutes
```

| parameter | default | why |
|---|---|---|
| `thresholdRemaining` | 1000 | start remediation here |
| `safetyReserve` | 1000 | reaction margin before the threshold |
| `minIntervalMin` | 15 | each probe costs tokens; do not over-probe |
| `maxIntervalActiveMin` | 30 | sessions are hot, burst likely |
| `maxIntervalIdleMin` | 90 | long sleep, but bounded (silent-death guard) |
| `idleAfterMin` | 8 | heartbeat staleness threshold |
| `burstFactor` | 1.5 | rate inflation for multi-session / heavy models |
| `heavyModels` | `[]` | model name substrings treated as heavy burners |

Approval polling after an action uses exponential backoff (`120s → 240s →
480s`, max 3 probes), never per-second polling.

## Quickstart

Requires Node.js >= 20, zero dependencies.

```bash
node --test                 # 14 tests
node examples/plan-example.mjs
```

Wire the activity hook (example for a host that runs shell hooks on lifecycle
events):

```json
{
  "hooks": {
    "UserPromptSubmit": "node /path/to/quota-guard/hooks/heartbeat.js /path/to/activity.jsonl",
    "PostToolUse": "node /path/to/quota-guard/hooks/heartbeat.js /path/to/activity.jsonl",
    "Stop": "node /path/to/quota-guard/hooks/heartbeat.js /path/to/activity.jsonl"
  }
}
```

Use the controller at the end of a guard run:

```js
import { planFromState, appendHistory, saveState } from 'quota-guard';

const plan = planFromState(state, { activityFile: '/path/to/activity.jsonl' });
// plan.intervalMin -> arm the next run (cron update / one-shot at)
state.scheduler = {
  mode: plan.mode,
  nextIntervalMin: plan.intervalMin,
  rateCreditsPerMin: plan.sampledRate,
  computedAt: new Date().toISOString(),
};
saveState('state.json', state);
```

## Repository layout

```
src/          controller, activity, ledger, plan (zero-dep ESM)
hooks/        heartbeat.js — fail-open lifecycle hook (stdin JSON -> JSONL)
adapters/     adapter contract + pku-qoder-quota reference workflow
docs/         problem.md (formal model + open problems), architecture.md
examples/     state.example.json, plan-example.mjs
test/         node --test suites
```

## Open problems

1. How large may `T_max(idle)` be before burst-onset exposure outweighs probe
   savings? Needs real burst traces.
2. **Wake-on-event**: shorten an already-sleeping schedule when a prompt arrives
   or a heavy-runner model starts, without spawning a full probe agent.
3. Better rate estimation than EMA: change-point / Bayesian filters over
   idle↔burst regimes.
4. Activity signal coverage on hosts without lifecycle hooks.
5. A small public benchmark of agent burn traces to compare policies on the
   same objective `J`.
6. Safe remediation primitives: consent, audit logging, and credential-free
   boundaries for portal automation.

## Contributing

Issues and PRs are welcome — especially:

- adapters for other providers (Codex, Claude Code, Antigravity, ...), with
  sanitized `policy.json` and no account data;
- burn-trace datasets (timestamps + remaining snapshots + session/model events,
  anonymized);
- controller variants with simulations against trace logs.

Keep secrets, credentials, account identifiers and personal ledger data out of
issues and PRs.

## License

MIT — see [LICENSE](LICENSE).
