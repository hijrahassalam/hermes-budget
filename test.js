import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBudgetStore,
  BudgetEnforcer,
  createMiddleware,
  formatReport,
} from './index.js';

// ── createBudgetStore ─────────────────────────────────────────────────────

describe('createBudgetStore', () => {
  it('returns a Map', () => {
    const store = createBudgetStore();
    assert.ok(store instanceof Map);
    assert.equal(store.size, 0);
  });

  it('can be passed into BudgetEnforcer', () => {
    const store = createBudgetStore();
    const enforcer = new BudgetEnforcer({ store });
    enforcer.setBudget('p1', { dailyLimit: 100 });
    assert.equal(store.size, 1);
    assert.ok(store.has('p1'));
  });
});

// ── BudgetEnforcer instantiation ──────────────────────────────────────────

describe('BudgetEnforcer', () => {
  it('instantiates without arguments', () => {
    const e = new BudgetEnforcer();
    assert.ok(e instanceof BudgetEnforcer);
    assert.equal(e.listBudgets().length, 0);
  });
});

// ── setBudget and checkBudget basic flow ──────────────────────────────────

describe('setBudget + checkBudget', () => {
  it('checkBudget returns allowed=true when no budget set', () => {
    const e = new BudgetEnforcer();
    const c = e.checkBudget('unknown');
    assert.equal(c.allowed, true);
    assert.equal(c.warning, null);
  });

  it('setBudget then checkBudget returns correct limits', () => {
    const e = new BudgetEnforcer();
    e.setBudget('t1', { dailyLimit: 1000, monthlyLimit: 30000 });
    const c = e.checkBudget('t1');
    assert.equal(c.allowed, true);
    assert.equal(c.limit.daily, 1000);
    assert.equal(c.limit.monthly, 30000);
    assert.equal(c.used.dailyTokens, 0);
    assert.equal(c.remaining.daily, 1000);
  });
});

// ── recordUsage accumulates correctly ─────────────────────────────────────

describe('recordUsage', () => {
  it('accumulates tokens and cost', () => {
    const e = new BudgetEnforcer();
    e.recordUsage('u1', { tokens: 100, costUSD: 0.05 });
    e.recordUsage('u1', { tokens: 200, costUSD: 0.10 });
    const u = e.getUsage('u1');
    assert.equal(u.dailyTokens, 300);
    assert.equal(u.monthlyTokens, 300);
    assert.ok(Math.abs(u.totalCostUSD - 0.15) < 1e-10);
  });

  it('tracks per-session tokens', () => {
    const e = new BudgetEnforcer();
    e.recordUsage('u2', { tokens: 50, sessionId: 's1' });
    e.recordUsage('u2', { tokens: 75, sessionId: 's1' });
    e.recordUsage('u2', { tokens: 30, sessionId: 's2' });
    const u = e.getUsage('u2');
    assert.equal(u.sessionTokens['s1'], 125);
    assert.equal(u.sessionTokens['s2'], 30);
  });

  it('creates implicit entry if profile not pre-configured', () => {
    const e = new BudgetEnforcer();
    e.recordUsage('new-profile', { tokens: 10 });
    const u = e.getUsage('new-profile');
    assert.ok(u);
    assert.equal(u.dailyTokens, 10);
  });
});

// ── Daily limit enforcement ───────────────────────────────────────────────

describe('daily limit enforcement', () => {
  it('blocks when daily limit exceeded with action=block', () => {
    const e = new BudgetEnforcer();
    e.setBudget('d1', { dailyLimit: 100, action: 'block' });
    e.recordUsage('d1', { tokens: 100 });
    assert.throws(() => e.checkBudget('d1'), /Budget exceeded/);
  });

  it('pauses when daily limit exceeded with action=pause', () => {
    const e = new BudgetEnforcer();
    e.setBudget('d2', { dailyLimit: 100, action: 'pause' });
    e.recordUsage('d2', { tokens: 150 });
    const c = e.checkBudget('d2');
    assert.equal(c.allowed, false);
    assert.ok(c.warning);
  });

  it('still allowed when under daily limit', () => {
    const e = new BudgetEnforcer();
    e.setBudget('d3', { dailyLimit: 1000, action: 'pause' });
    e.recordUsage('d3', { tokens: 500 });
    const c = e.checkBudget('d3');
    assert.equal(c.allowed, true);
    assert.equal(c.remaining.daily, 500);
  });
});

// ── Monthly limit enforcement ─────────────────────────────────────────────

describe('monthly limit enforcement', () => {
  it('blocks when monthly limit exceeded', () => {
    const e = new BudgetEnforcer();
    e.setBudget('m1', { monthlyLimit: 500, action: 'block' });
    e.recordUsage('m1', { tokens: 500 });
    assert.throws(() => e.checkBudget('m1'), /Budget exceeded/);
  });

  it('remaining reflects monthly limit', () => {
    const e = new BudgetEnforcer();
    e.setBudget('m2', { monthlyLimit: 1000, action: 'pause' });
    e.recordUsage('m2', { tokens: 300 });
    const c = e.checkBudget('m2');
    assert.equal(c.remaining.monthly, 700);
  });
});

// ── Per-session limit enforcement ─────────────────────────────────────────

describe('per-session limit', () => {
  it('per-session limit is recorded in usage', () => {
    const e = new BudgetEnforcer();
    e.setBudget('s1', { perSessionLimit: 200 });
    e.recordUsage('s1', { tokens: 150, sessionId: 'sess1' });
    const u = e.getUsage('s1');
    assert.equal(u.sessionTokens['sess1'], 150);
  });
});

// ── Cost limit in USD ─────────────────────────────────────────────────────

describe('cost limit USD', () => {
  it('blocks when cost limit exceeded', () => {
    const e = new BudgetEnforcer();
    e.setBudget('c1', { costLimitUSD: 1.00, action: 'block' });
    e.recordUsage('c1', { tokens: 100, costUSD: 1.50 });
    assert.throws(() => e.checkBudget('c1'), /Budget exceeded/);
  });

  it('allows when under cost limit', () => {
    const e = new BudgetEnforcer();
    e.setBudget('c2', { costLimitUSD: 5.00, action: 'pause' });
    e.recordUsage('c2', { tokens: 100, costUSD: 2.00 });
    const c = e.checkBudget('c2');
    assert.equal(c.allowed, true);
    assert.equal(c.remaining.costUSD, 3.00);
  });
});

// ── warnAt threshold triggers warning ─────────────────────────────────────

describe('warnAt threshold', () => {
  it('triggers warning when usage exceeds warnAt percent', () => {
    const e = new BudgetEnforcer();
    e.setBudget('w1', { dailyLimit: 100, warnAt: 50, action: 'notify' });
    e.recordUsage('w1', { tokens: 60 });
    const c = e.checkBudget('w1');
    assert.ok(c.warning);
    assert.match(c.warning, /60\.0%/);
  });

  it('no warning when under warnAt', () => {
    const e = new BudgetEnforcer();
    e.setBudget('w2', { dailyLimit: 100, warnAt: 80, action: 'notify' });
    e.recordUsage('w2', { tokens: 50 });
    const c = e.checkBudget('w2');
    assert.equal(c.warning, null);
  });
});

// ── Different actions ─────────────────────────────────────────────────────

describe('actions', () => {
  it('pause: returns allowed=false', () => {
    const e = new BudgetEnforcer();
    e.setBudget('a1', { dailyLimit: 10, action: 'pause' });
    e.recordUsage('a1', { tokens: 20 });
    assert.equal(e.checkBudget('a1').allowed, false);
  });

  it('notify: returns allowed=true with warning', () => {
    const e = new BudgetEnforcer();
    e.setBudget('a2', { dailyLimit: 10, action: 'notify' });
    e.recordUsage('a2', { tokens: 20 });
    const c = e.checkBudget('a2');
    assert.equal(c.allowed, true);
    assert.ok(c.warning);
  });

  it('switch: returns allowed=true with switch suggestion', () => {
    const e = new BudgetEnforcer();
    e.setBudget('a3', { dailyLimit: 10, action: 'switch' });
    e.recordUsage('a3', { tokens: 20 });
    const c = e.checkBudget('a3');
    assert.equal(c.allowed, true);
    assert.match(c.warning, /cheaper model/);
  });

  it('block: throws error', () => {
    const e = new BudgetEnforcer();
    e.setBudget('a4', { dailyLimit: 10, action: 'block' });
    e.recordUsage('a4', { tokens: 20 });
    assert.throws(() => e.checkBudget('a4'), /Budget exceeded/);
  });
});

// ── resetDaily ────────────────────────────────────────────────────────────

describe('resetDaily', () => {
  it('clears daily counters but preserves monthly', () => {
    const e = new BudgetEnforcer();
    e.setBudget('r1', { dailyLimit: 1000, monthlyLimit: 10000 });
    e.recordUsage('r1', { tokens: 500, costUSD: 0.25 });
    e.resetDaily('r1');
    const u = e.getUsage('r1');
    assert.equal(u.dailyTokens, 0);
    assert.equal(u.monthlyTokens, 500);
    assert.equal(u.totalCostUSD, 0.25);
  });
});

// ── resetAll ──────────────────────────────────────────────────────────────

describe('resetAll', () => {
  it('resets all usage across all profiles', () => {
    const e = new BudgetEnforcer();
    e.setBudget('x1', { dailyLimit: 1000 });
    e.setBudget('x2', { dailyLimit: 1000 });
    e.recordUsage('x1', { tokens: 100, costUSD: 0.10 });
    e.recordUsage('x2', { tokens: 200, costUSD: 0.20, sessionId: 's1' });
    e.resetAll();
    const u1 = e.getUsage('x1');
    const u2 = e.getUsage('x2');
    assert.equal(u1.dailyTokens, 0);
    assert.equal(u1.monthlyTokens, 0);
    assert.equal(u1.totalCostUSD, 0);
    assert.equal(u2.dailyTokens, 0);
    assert.equal(u2.monthlyTokens, 0);
    assert.deepEqual(u2.sessionTokens, {});
  });
});

// ── Middleware ─────────────────────────────────────────────────────────────

describe('createMiddleware', () => {
  it('wraps a function and checks budget before calling', async () => {
    const e = new BudgetEnforcer();
    e.setBudget('mw1', { dailyLimit: 100, action: 'pause' });
    e.recordUsage('mw1', { tokens: 150 });

    const wrap = createMiddleware(e);
    let called = false;
    const fn = async () => { called = true; return { tokens: 10 }; };
    const wrapped = wrap(fn, 'mw1');

    const result = await wrapped();
    assert.equal(called, false);
    assert.equal(result.skipped, true);
  });

  it('calls function and records usage when within budget', async () => {
    const e = new BudgetEnforcer();
    e.setBudget('mw2', { dailyLimit: 10000 });

    const wrap = createMiddleware(e);
    const fn = async () => ({ tokens: 100, costUSD: 0.05 });
    const wrapped = wrap(fn, 'mw2', 'session-abc');

    const result = await wrapped();
    assert.equal(result.tokens, 100);
    const u = e.getUsage('mw2');
    assert.equal(u.dailyTokens, 100);
    assert.equal(u.totalCostUSD, 0.05);
    assert.equal(u.sessionTokens['session-abc'], 100);
  });

  it('records usage from usage.total_tokens field', async () => {
    const e = new BudgetEnforcer();
    e.setBudget('mw3', { dailyLimit: 10000 });

    const wrap = createMiddleware(e);
    const fn = async () => ({ usage: { total_tokens: 50 } });
    const wrapped = wrap(fn, 'mw3');

    await wrapped();
    const u = e.getUsage('mw3');
    assert.equal(u.dailyTokens, 50);
  });
});

// ── Multiple profiles are independent ─────────────────────────────────────

describe('multiple profiles independence', () => {
  it('profiles do not interfere with each other', () => {
    const e = new BudgetEnforcer();
    e.setBudget('alice', { dailyLimit: 100, action: 'pause' });
    e.setBudget('bob',   { dailyLimit: 500, action: 'notify' });

    e.recordUsage('alice', { tokens: 150 });
    e.recordUsage('bob',   { tokens: 100 });

    const ca = e.checkBudget('alice');
    const cb = e.checkBudget('bob');

    assert.equal(ca.allowed, false); // alice exceeded
    assert.equal(cb.allowed, true);  // bob is fine
    assert.equal(cb.remaining.daily, 400);
  });
});

// ── listBudgets ───────────────────────────────────────────────────────────

describe('listBudgets', () => {
  it('lists all configured budgets', () => {
    const e = new BudgetEnforcer();
    e.setBudget('p1', { dailyLimit: 100 });
    e.setBudget('p2', { dailyLimit: 200 });
    const list = e.listBudgets();
    assert.equal(list.length, 2);
    const ids = list.map(b => b.profileId).sort();
    assert.deepEqual(ids, ['p1', 'p2']);
  });
});

// ── getUsage returns null for unknown ─────────────────────────────────────

describe('getUsage', () => {
  it('returns null for unknown profile', () => {
    const e = new BudgetEnforcer();
    assert.equal(e.getUsage('nonexistent'), null);
  });
});

// ── formatReport ──────────────────────────────────────────────────────────

describe('formatReport', () => {
  it('returns no-data message for null usage', () => {
    const r = formatReport('p1', null);
    assert.match(r, /No usage data/);
  });

  it('formats usage report correctly', () => {
    const usage = {
      dailyTokens: 1500,
      monthlyTokens: 45000,
      totalCostUSD: 2.35,
      sessionTokens: { 's1': 1000, 's2': 500 },
    };
    const r = formatReport('alice', usage);
    assert.match(r, /alice/);
    assert.match(r, /1,500/);
    assert.match(r, /45,000/);
    assert.match(r, /\$2\.3500/);
    assert.match(r, /s1/);
    assert.match(r, /s2/);
  });
});
