# hermes-budget

3 Hermes agent profiles shared one API key. Profile #2 burned $2,000 on a retry loop between midnight and 4 AM. Nobody noticed until the credit card statement. **hermes-budget** enforces per-profile, per-session token limits with auto-pause — so one rogue agent can't bankrupt the others.

## Features

- **Per-profile budgets** — daily token limits, monthly limits, per-session caps, USD cost ceilings
- **Zero dependencies** — pure ESM, works anywhere Node.js runs
- **4 enforcement actions** — `pause`, `notify`, `switch`, `block`
- **Middleware integration** — wrap any LLM call with automatic budget checks
- **Warning thresholds** — get notified before you hit the wall
- **In-memory store** — no database required, bring your own persistence if needed

## Install

```bash
npm install hermes-budget
```

## Quick Start

```js
import { BudgetEnforcer, createMiddleware, formatReport } from 'hermes-budget';

const enforcer = new BudgetEnforcer();

// Set budgets for each tenant/profile
enforcer.setBudget('agent-alice', {
  dailyLimit: 100_000,      // 100K tokens/day
  monthlyLimit: 2_000_000,  // 2M tokens/month
  costLimitUSD: 50,         // $50/month cap
  warnAt: 80,               // warn at 80% usage
  action: 'pause',          // auto-pause when exceeded
});

enforcer.setBudget('agent-bob', {
  dailyLimit: 50_000,
  action: 'block',          // throw error when exceeded
});

// Record usage after each LLM call
enforcer.recordUsage('agent-alice', {
  tokens: 1500,
  costUSD: 0.045,
  sessionId: 'session-abc',
});

// Check before making a call
const status = enforcer.checkBudget('agent-alice');
if (!status.allowed) {
  console.log('Budget exceeded:', status.warning);
}

console.log(formatReport('agent-alice', enforcer.getUsage('agent-alice')));
```

## API Reference

### `createBudgetStore()`

Creates an isolated in-memory `Map` for storing budgets and usage. Use this when you need multiple independent stores.

### `new BudgetEnforcer(opts?)`

| Option | Type | Description |
|--------|------|-------------|
| `store` | `Map` | Pre-existing store from `createBudgetStore()` |

### `enforcer.setBudget(profileId, budget)`

Configure budget limits for a profile.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `dailyLimit` | `number` | `Infinity` | Max tokens per UTC day |
| `monthlyLimit` | `number` | `Infinity` | Max tokens per UTC month |
| `perSessionLimit` | `number` | `Infinity` | Max tokens per session |
| `costLimitUSD` | `number` | `Infinity` | Max cumulative USD spend |
| `warnAt` | `number` | `80` | Percentage threshold for warnings |
| `action` | `string` | `'notify'` | Enforcement action (see below) |

### `enforcer.checkBudget(profileId)`

Returns an object:

```js
{
  allowed: boolean,        // whether the profile can continue
  remaining: { daily, monthly, costUSD },
  used: { dailyTokens, monthlyTokens, totalCostUSD },
  limit: { daily, monthly, costUSD },
  percentUsed: { daily, monthly, costUSD },
  warning: string | null,  // warning message if threshold exceeded
}
```

### `enforcer.recordUsage(profileId, { tokens, costUSD, sessionId })`

Record token and cost usage. Accumulates into daily, monthly, and per-session counters.

### `enforcer.getUsage(profileId)`

Returns current usage stats or `null` if profile has no usage.

### `enforcer.resetDaily(profileId)`

Reset daily token counter for a profile. Monthly totals and cost are preserved.

### `enforcer.resetAll()`

Reset all usage counters across all profiles.

### `enforcer.listBudgets()`

Returns `Array<{ profileId, budget }>` for all configured profiles.

### `createMiddleware(enforcer)`

Returns a `wrap(fn, profileId, sessionId?)` function. The wrapped function:

1. Checks budget **before** calling `fn` — skips if paused
2. Calls `fn(...args)`
3. Records usage from the result (`result.tokens`, `result.usage.total_tokens`, `result.costUSD`)

```js
const wrap = createMiddleware(enforcer);

const llmCall = wrap(async (prompt) => {
  const res = await fetch('https://api.openai.com/v1/chat/completions', { ... });
  return res.json();
}, 'agent-alice', 'session-123');

// Budget is checked automatically
const result = await llmCall('Hello');
```

### `formatReport(profileId, usage)`

Returns a human-readable string report for the given usage object.

## Multi-Tenant Budget Example

```js
import { BudgetEnforcer } from 'hermes-budget';

const enforcer = new BudgetEnforcer();

// Each tenant gets their own budget
const tenants = [
  { id: 'startup-acme',    daily: 50_000,  monthly: 1_000_000, cost: 25  },
  { id: 'enterprise-corp', daily: 500_000, monthly: 10_000_000, cost: 500 },
  { id: 'freelancer-dave', daily: 10_000,  monthly: 200_000,    cost: 5   },
];

for (const t of tenants) {
  enforcer.setBudget(t.id, {
    dailyLimit: t.daily,
    monthlyLimit: t.monthly,
    costLimitUSD: t.cost,
    warnAt: 75,
    action: 'pause',
  });
}

// Each agent checks its own budget independently
function makeAgent(tenantId) {
  return {
    async chat(message) {
      const check = enforcer.checkBudget(tenantId);
      if (!check.allowed) return `Paused: ${check.warning}`;
      // ... call LLM ...
      enforcer.recordUsage(tenantId, { tokens: 500, costUSD: 0.015 });
    }
  };
}
```

## Actions

When a budget is exceeded, the `action` determines behavior:

| Action | Behavior |
|--------|----------|
| `pause` | `checkBudget()` returns `{ allowed: false }` — stop making calls |
| `notify` | `checkBudget()` returns `{ allowed: true }` with a warning — log and continue |
| `switch` | Same as `notify` but suggests switching to a cheaper model |
| `block` | `checkBudget()` **throws an Error** — hard stop |

## License

MIT © 2026 hijrahassalam
