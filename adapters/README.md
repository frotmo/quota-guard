# Adapters

An adapter binds `quota-guard` to one provider: how to observe the balance,
when automated remediation is allowed, how to perform it safely, and how to
verify it landed. See `docs/architecture.md` for the contract.

| Adapter | Observe | Act | Status |
|---|---|---|---|
| [pku-qoder-quota](pku-qoder-quota/) | Qoder app usage API (`account.usage`) | university self-service portal (browser workflow) | reference write-up, in use |

Adapters are intentionally split into:

- **executable code** (zero-dependency JS in `src/`, tested with `node --test`);
- **workflow adapters** (markdown + `policy.json`): when remediation requires a
  logged-in human portal and browser automation guided by an agent, the adapter
  is a specification plus policy, not a script that holds credentials.

## Writing a new adapter

1. Find the cheapest balance API; map it to the observation fields.
2. List gates: in-flight request, cooldown after submit, failed-request
   backoff, plan-specific caps.
3. Write the remediation steps and the authoritative verification step.
4. Copy `policy.example.json`, adjust defaults, and document the safety
   boundary you follow.
5. Open a PR with a `README.md` in `adapters/<name>/` and, if it needs code,
   fixtures under `test/`. No real account data or credentials in tests.
