/**
 * hermes-budget — Token budget enforcement for multi-tenant AI agents.
 * Zero dependencies. Pure ESM.
 */

// ── In-memory budget store ──────────────────────────────────────────────────

/**
 * Create a new in-memory budget store.
 * Each store is isolated — no external DB required.
 */
export function createBudgetStore() {
  return new Map();
}

// ── Budget Enforcer ─────────────────────────────────────────────────────────

export class BudgetEnforcer {
  /**
   * @param {object} [opts]
   * @param {Map} [opts.store] — optional pre-existing store from createBudgetStore()
   */
  constructor(opts = {}) {
    /** @type {Map<string, object>} profileId → budget + usage */
    this.store = opts.store || createBudgetStore();
  }

  // ── Configure a budget ──────────────────────────────────────────────────

  /**
   * Set (or update) the budget for a given profile / tenant.
   *
   * @param {string} profileId
   * @param {object} budget
   * @param {number}  [budget.dailyLimit]       — max tokens per UTC day
   * @param {number}  [budget.monthlyLimit]     — max tokens per UTC month
   * @param {number}  [budget.perSessionLimit]  — max tokens per sessionId
   * @param {number}  [budget.costLimitUSD]     — max cumulative USD spend
   * @param {number}  [budget.warnAt]           — percent (0-100) at which to warn
   * @param {string}  [budget.action]           — 'pause' | 'notify' | 'switch' | 'block'
   */
  setBudget(profileId, budget = {}) {
    const existing = this.store.get(profileId);
    const entry = existing || {
      budget: {},
      usage: { dailyTokens: 0, monthlyTokens: 0, sessionTokens: {}, totalCostUSD: 0 },
    };
    entry.budget = {
      dailyLimit:      budget.dailyLimit      ?? Infinity,
      monthlyLimit:    budget.monthlyLimit    ?? Infinity,
      perSessionLimit: budget.perSessionLimit ?? Infinity,
      costLimitUSD:    budget.costLimitUSD    ?? Infinity,
      warnAt:          budget.warnAt          ?? 80,
      action:          budget.action          ?? 'notify',
    };
    this.store.set(profileId, entry);
  }

  // ── Internal helpers ────────────────────────────────────────────────────

  _getEntry(profileId) {
    return this.store.get(profileId);
  }

  _percentUsed(used, limit) {
    if (limit === Infinity || limit === 0) return 0;
    return Math.min(100, (used / limit) * 100);
  }

  _isExceeded(used, limit) {
    return limit !== Infinity && used >= limit;
  }

  // ── Check budget ────────────────────────────────────────────────────────

  /**
   * Check whether a profile is within budget.
   *
   * @param {string} profileId
   * @returns {{ allowed: boolean, remaining: object, used: object, limit: object, percentUsed: object, warning: string|null }}
   */
  checkBudget(profileId) {
    const entry = this._getEntry(profileId);
    if (!entry) {
      return {
        allowed: true,
        remaining: { daily: Infinity, monthly: Infinity, costUSD: Infinity },
        used: { dailyTokens: 0, monthlyTokens: 0, totalCostUSD: 0 },
        limit: { daily: Infinity, monthly: Infinity, costUSD: Infinity },
        percentUsed: { daily: 0, monthly: 0, costUSD: 0 },
        warning: null,
      };
    }

    const { budget, usage } = entry;
    const pctDaily   = this._percentUsed(usage.dailyTokens,   budget.dailyLimit);
    const pctMonthly = this._percentUsed(usage.monthlyTokens,  budget.monthlyLimit);
    const pctCost    = this._percentUsed(usage.totalCostUSD,   budget.costLimitUSD);
    const maxPct     = Math.max(pctDaily, pctMonthly, pctCost);

    const exceeded =
      this._isExceeded(usage.dailyTokens,   budget.dailyLimit) ||
      this._isExceeded(usage.monthlyTokens,  budget.monthlyLimit) ||
      this._isExceeded(usage.totalCostUSD,   budget.costLimitUSD);

    let warning = null;
    if (maxPct >= budget.warnAt) {
      warning = `Usage at ${maxPct.toFixed(1)}% of budget limit`;
    }

    let allowed = true;
    if (exceeded) {
      const action = budget.action;
      if (action === 'block') {
        throw new Error(`Budget exceeded for profile "${profileId}": ${warning || 'limit reached'}`);
      }
      if (action === 'pause') {
        allowed = false;
      }
      // 'notify' and 'switch' just set the warning — allowed stays true
      if (!warning) warning = 'Budget limit reached';
      if (action === 'switch') {
        warning += ' — consider switching to a cheaper model';
      }
    }

    return {
      allowed,
      remaining: {
        daily:   Math.max(0, budget.dailyLimit   - usage.dailyTokens),
        monthly: Math.max(0, budget.monthlyLimit  - usage.monthlyTokens),
        costUSD: Math.max(0, budget.costLimitUSD  - usage.totalCostUSD),
      },
      used: {
        dailyTokens:   usage.dailyTokens,
        monthlyTokens: usage.monthlyTokens,
        totalCostUSD:  usage.totalCostUSD,
      },
      limit: {
        daily:   budget.dailyLimit,
        monthly: budget.monthlyLimit,
        costUSD: budget.costLimitUSD,
      },
      percentUsed: {
        daily:   pctDaily,
        monthly: pctMonthly,
        costUSD: pctCost,
      },
      warning,
    };
  }

  // ── Record usage ────────────────────────────────────────────────────────

  /**
   * Record token/cost usage for a profile.
   *
   * @param {string} profileId
   * @param {object}  usage
   * @param {number}  [usage.tokens]     — tokens consumed
   * @param {number}  [usage.costUSD]    — USD cost
   * @param {string}  [usage.sessionId]  — session identifier
   */
  recordUsage(profileId, usage = {}) {
    let entry = this._getEntry(profileId);
    if (!entry) {
      entry = {
        budget: { dailyLimit: Infinity, monthlyLimit: Infinity, perSessionLimit: Infinity, costLimitUSD: Infinity, warnAt: 80, action: 'notify' },
        usage: { dailyTokens: 0, monthlyTokens: 0, sessionTokens: {}, totalCostUSD: 0 },
      };
      this.store.set(profileId, entry);
    }

    const tokens  = usage.tokens  || 0;
    const costUSD = usage.costUSD || 0;

    entry.usage.dailyTokens   += tokens;
    entry.usage.monthlyTokens += tokens;
    entry.usage.totalCostUSD  += costUSD;

    if (usage.sessionId) {
      entry.usage.sessionTokens[usage.sessionId] =
        (entry.usage.sessionTokens[usage.sessionId] || 0) + tokens;
    }
  }

  // ── Get usage ───────────────────────────────────────────────────────────

  /**
   * Get current usage stats for a profile.
   * @param {string} profileId
   * @returns {object|null}
   */
  getUsage(profileId) {
    const entry = this._getEntry(profileId);
    if (!entry) return null;
    return { ...entry.usage, sessionTokens: { ...entry.usage.sessionTokens } };
  }

  // ── Reset ───────────────────────────────────────────────────────────────

  /**
   * Reset daily counters for a profile.
   * @param {string} profileId
   */
  resetDaily(profileId) {
    const entry = this._getEntry(profileId);
    if (entry) {
      entry.usage.dailyTokens = 0;
    }
  }

  /**
   * Reset ALL usage across ALL profiles.
   */
  resetAll() {
    for (const entry of this.store.values()) {
      entry.usage.dailyTokens   = 0;
      entry.usage.monthlyTokens = 0;
      entry.usage.sessionTokens = {};
      entry.usage.totalCostUSD  = 0;
    }
  }

  // ── List budgets ────────────────────────────────────────────────────────

  /**
   * List all active budgets.
   * @returns {Array<{ profileId: string, budget: object }>}
   */
  listBudgets() {
    const result = [];
    for (const [profileId, entry] of this.store) {
      result.push({ profileId, budget: { ...entry.budget } });
    }
    return result;
  }
}

// ── Middleware ───────────────────────────────────────────────────────────────

/**
 * Create a middleware wrapper that checks budget before and records usage after
 * an LLM call.
 *
 * @param {BudgetEnforcer} enforcer
 * @returns {(fn: Function, profileId: string, sessionId?: string) => Function}
 */
export function createMiddleware(enforcer) {
  return function wrap(fn, profileId, sessionId) {
    return async function wrapped(...args) {
      // Check budget before calling
      const check = enforcer.checkBudget(profileId);
      if (!check.allowed) {
        return { skipped: true, reason: check.warning, budget: check };
      }

      // Call the original function
      const result = await fn(...args);

      // If result contains usage info, record it
      if (result && typeof result === 'object') {
        enforcer.recordUsage(profileId, {
          tokens:    result.tokens  || result.usage?.total_tokens || 0,
          costUSD:   result.costUSD || result.cost_usd || 0,
          sessionId: sessionId,
        });
      }

      return result;
    };
  };
}

// ── Report formatter ────────────────────────────────────────────────────────

/**
 * Format a human-readable usage report for a profile.
 *
 * @param {string} profileId
 * @param {object} usage — as returned by getUsage()
 * @returns {string}
 */
export function formatReport(profileId, usage) {
  if (!usage) return `No usage data for profile "${profileId}".`;

  const lines = [
    `── Budget Report: ${profileId} ──`,
    `  Daily tokens used:   ${usage.dailyTokens.toLocaleString()}`,
    `  Monthly tokens used: ${usage.monthlyTokens.toLocaleString()}`,
    `  Total cost (USD):    $${usage.totalCostUSD.toFixed(4)}`,
  ];

  const sessions = usage.sessionTokens || {};
  const sessionIds = Object.keys(sessions);
  if (sessionIds.length > 0) {
    lines.push('  Sessions:');
    for (const sid of sessionIds) {
      lines.push(`    ${sid}: ${sessions[sid].toLocaleString()} tokens`);
    }
  }

  return lines.join('\n');
}
