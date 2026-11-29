'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../src/engine/deposits');
const { start } = require('./helpers/harness');

const plan = (o = {}) => ({
  frequency: 'monthly', installment_amount: 500, rate: 12, interest_type: 'compound', compounding: 'monthly',
  start_date: '2026-01-01', tenure_months: 12, maturity_date: '2027-01-01', lock_in_months: 0, early_exit_rate: 0, ...o,
});

/* ---------------- engine ---------------- */
test('engine: lump sum, compound monthly and simple', () => {
  const lump = plan({ frequency: 'lumpsum', installment_amount: 10000 });
  assert.equal(D.projectMaturity(lump).payable, 1126825);
  assert.equal(D.projectMaturity({ ...lump, interest_type: 'simple' }).payable, 1120000);
  assert.equal(D.projectMaturity({ ...lump, interest_type: 'compound', compounding: 'yearly' }).payable, 1120000);
});

test('engine: monthly SIP 500 x 12 at 12% (deposits at start of each month)', () => {
  const p = D.projectMaturity(plan());
  assert.equal(p.instalments, 12);
  assert.equal(p.principal, 600000);
  assert.equal(p.payable, 640466); // 500 x annuity-due factor
});

test('engine: schedules for each frequency', () => {
  assert.equal(D.schedule(plan()).length, 12);
  assert.equal(D.schedule(plan({ frequency: 'daily', tenure_months: 1, maturity_date: '2026-02-01' })).length, 31);
  assert.deepEqual(D.schedule(plan({ frequency: 'yearly', tenure_months: 36, maturity_date: '2029-01-01' })), ['2026-01-01', '2027-01-01', '2028-01-01']);
  assert.deepEqual(D.schedule(plan({ frequency: 'lumpsum' })), ['2026-01-01']);
});

test('engine: interest follows real deposit dates (late payment earns less)', () => {
  const onTime = D.quote(plan(), [{ paid_on: '2026-01-01', amountPaise: 50000 }], '2027-01-01');
  const late = D.quote(plan(), [{ paid_on: '2026-04-01', amountPaise: 50000 }], '2027-01-01');
  assert.ok(late.interest < onTime.interest);
  assert.equal(D.quote(plan(), [{ paid_on: '2026-01-01', amountPaise: 50000 }], '2028-06-01').interest, onTime.interest); // stops at maturity
});

test('engine: accrued is what is earned at the full plan rate, whatever the early-exit rate', () => {
  const dep = [{ paid_on: '2026-01-01', amountPaise: 1000000 }];
  const q = D.quote(plan({ frequency: 'lumpsum', interest_type: 'simple', rate: 10, early_exit_rate: 0 }), dep, '2026-07-01');
  assert.equal(q.interest, 0); // pays nothing extra if taken out now
  assert.equal(q.accrued, 49589); // 10000 x 10% x 181 / 365 earned on paper
});

test('engine: lock-in phases and early-exit rate', () => {
  const p = plan({ lock_in_months: 6, early_exit_rate: 6 });
  const dep = [{ paid_on: '2026-01-01', amountPaise: 100000 }];
  assert.equal(D.quote(p, dep, '2026-03-01').phase, 'locked');
  assert.equal(D.quote(p, dep, '2026-03-01').can_withdraw, false);
  const early = D.quote(p, dep, '2026-07-01');
  assert.equal(early.phase, 'early');
  assert.equal(early.rate_used, 6);
  assert.equal(D.quote(p, dep, '2027-01-01').phase, 'matured');
  assert.equal(D.quote(plan({ lock_in_months: 0 }), dep, '2026-02-01').can_withdraw, true); // no lock-in
  assert.equal(D.quote(plan({ early_exit_rate: 0 }), dep, '2026-07-01').interest, 0); // early exit = principal only
});

/* ---------------- API ---------------- */
let h, owner, staff, party;
test.before(async () => {
  h = await start({ today: '2026-06-15' });
  await h.addUser('owner1', 'owner');
  await h.addUser('staff1', 'staff');
  owner = await h.login('owner1');
  staff = await h.login('staff1');
  await h.req('POST', '/api/ledger', { kind: 'capital_in', entry_date: '2026-01-01', amount: 100000 }, owner);
  party = (await h.req('POST', '/api/parties', { name: 'Sunil Investor', phone: '9876500099' }, owner)).data.id;
});
test.after(async () => { await h.close(); });

const cash = async () => (await h.req('GET', '/api/ledger', undefined, owner)).data.cash;
const body = (o = {}) => ({ party_id: party, frequency: 'monthly', installment_amount: 500, rate: 12, interest_type: 'compound', compounding: 'monthly', start_date: '2026-01-01', tenure_months: 12, lock_in_months: 0, ...o });

test('deposits: owner only', async () => {
  assert.equal((await h.req('GET', '/api/deposits', undefined, staff)).status, 403);
  assert.equal((await h.req('POST', '/api/deposits', body(), staff)).status, 403);
});

test('deposits: validation names the field', async () => {
  const lock = await h.req('POST', '/api/deposits', body({ lock_in_months: 24 }), owner);
  assert.equal(lock.status, 400);
  assert.ok(lock.data.fields.lock_in_months);
  const early = await h.req('POST', '/api/deposits', body({ early_exit_rate: 20 }), owner);
  assert.ok(early.data.fields.early_exit_rate);
  const future = await h.req('POST', '/api/deposits', body({ frequency: 'lumpsum', start_date: '2026-12-01' }), owner);
  assert.ok(future.data.fields.start_date);
  const noParty = await h.req('POST', '/api/deposits', body({ party_id: 9999 }), owner);
  assert.ok(noParty.data.fields.party_id);
});

test('deposits: preview shows what the investor gets at maturity', async () => {
  const r = await h.req('POST', '/api/deposits/preview', body({ frequency: 'lumpsum', installment_amount: 10000 }), owner);
  assert.equal(r.status, 200);
  assert.equal(r.data.maturity_date, '2027-01-01');
  assert.equal(r.data.projection.payable, 11268.25);
  const s = await h.req('POST', '/api/deposits/preview', body({ frequency: 'lumpsum', installment_amount: 10000, interest_type: 'simple' }), owner);
  assert.equal(s.data.projection.payable, 11200);
});

let sip, lump;
test('SIP with lock-in: deposits come in, cash book follows, withdrawal is blocked until lock-in ends', async () => {
  const before = await cash();
  const c = await h.req('POST', '/api/deposits', body({ lock_in_months: 6, early_exit_rate: 6 }), owner);
  assert.equal(c.status, 201);
  sip = c.data.id;
  assert.equal(await cash(), before); // recurring plan: no money moves until instalments arrive
  for (const d of ['2026-01-01', '2026-02-01', '2026-03-01']) {
    assert.equal((await h.req('POST', `/api/deposits/${sip}/payments`, { paid_on: d, amount: 500 }, owner)).status, 201);
  }
  assert.equal(await cash(), before + 1500);

  const det = (await h.req('GET', `/api/deposits/${sip}`, undefined, owner)).data;
  assert.equal(det.plan.plan_no, `DP${String(sip).padStart(6, '0')}`);
  assert.equal(det.plan.deposited, 1500);
  assert.equal(det.plan.today.phase, 'locked'); // today is 15 Jun 2026, lock-in ends 1 Jul 2026
  assert.equal(det.plan.today.can_withdraw, false);
  assert.equal(det.plan.next_due, '2026-04-01');
  assert.equal(det.plan.missed, 3); // Apr, May, Jun instalments not received yet

  const blocked = await h.req('POST', `/api/deposits/${sip}/withdraw`, { date: '2026-06-15' }, owner);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, 'LOCKED');
  assert.equal(blocked.data.lock_in_ends, '2026-07-01');
  assert.equal(await cash(), 100000 + 1500); // nothing moved
});

test('SIP: deposit rules (dates, closed/matured plans)', async () => {
  const early = await h.req('POST', `/api/deposits/${sip}/payments`, { paid_on: '2025-12-31', amount: 500 }, owner);
  assert.ok(early.data.fields.paid_on);
  const future = await h.req('POST', `/api/deposits/${sip}/payments`, { paid_on: '2026-07-01', amount: 500 }, owner);
  assert.ok(future.data.fields.paid_on);
  const zero = await h.req('POST', `/api/deposits/${sip}/payments`, { paid_on: '2026-04-01', amount: 0 }, owner);
  assert.ok(zero.data.fields.amount);
});

test('SIP: owner can pay out early inside lock-in; investor gets the early-exit rate; plan closes', async () => {
  const before = await cash();
  const q = (await h.req('GET', `/api/deposits/${sip}/quote?date=2026-06-15`, undefined, owner)).data;
  assert.equal(q.phase, 'locked');
  assert.equal(q.principal, 1500);
  assert.equal(q.rate_used, 6);
  const w = await h.req('POST', `/api/deposits/${sip}/withdraw`, { date: '2026-06-15', allow_locked: true }, owner);
  assert.equal(w.status, 201);
  assert.equal(w.data.principal, 1500);
  assert.equal(w.data.paid, 1500 + w.data.interest);
  assert.ok(w.data.interest > 30 && w.data.interest < 40); // 6% p.a. on three small deposits, a few months
  assert.equal(await cash(), before - w.data.paid);
  const det = (await h.req('GET', `/api/deposits/${sip}`, undefined, owner)).data;
  assert.equal(det.plan.status, 'closed');
  assert.equal(det.plan.paid_out, w.data.paid);
  assert.equal((await h.req('POST', `/api/deposits/${sip}/payments`, { paid_on: '2026-06-01', amount: 500 }, owner)).status, 400);
  assert.equal((await h.req('POST', `/api/deposits/${sip}/withdraw`, { date: '2026-06-15' }, owner)).status, 400);

  // reversing the payout reopens the plan and puts the money back
  const payout = det.payments.find((p) => p.kind === 'payout');
  assert.equal((await h.req('POST', `/api/deposit-payments/${payout.id}/reverse`, { reason: 'Wrong date' }, owner)).status, 200);
  assert.equal(await cash(), before);
  assert.equal((await h.req('GET', `/api/deposits/${sip}`, undefined, owner)).data.plan.status, 'active');
});

test('lump sum without lock-in: cash comes in at creation, can leave any time, simple interest', async () => {
  const before = await cash();
  const c = await h.req('POST', '/api/deposits', body({ frequency: 'lumpsum', installment_amount: 10000, interest_type: 'simple', rate: 10, start_date: '2026-01-01', tenure_months: 12, lock_in_months: 0, early_exit_rate: 10 }), owner);
  assert.equal(c.status, 201);
  lump = c.data.id;
  assert.equal(await cash(), before + 10000);
  assert.equal((await h.req('POST', `/api/deposits/${lump}/payments`, { paid_on: '2026-02-01', amount: 100 }, owner)).status, 400); // funded once
  const q = (await h.req('GET', `/api/deposits/${lump}/quote?date=2026-07-01`, undefined, owner)).data;
  assert.equal(q.phase, 'early');
  assert.equal(q.can_withdraw, true);
  assert.equal(q.interest, 495.89); // 10000 x 10% x 181 / 365
  const w = await h.req('POST', `/api/deposits/${lump}/withdraw`, { date: '2026-06-01' }, owner);
  assert.equal(w.status, 201);
  assert.equal(w.data.principal, 10000);
});

test('matured plan pays the full plan rate; low cash is flagged', async () => {
  const c = await h.req('POST', '/api/deposits', body({ frequency: 'lumpsum', installment_amount: 50000, start_date: '2025-01-01', tenure_months: 12, rate: 12 }), owner);
  const id = c.data.id;
  const q = (await h.req('GET', `/api/deposits/${id}/quote?date=2026-01-01`, undefined, owner)).data;
  assert.equal(q.phase, 'matured');
  assert.equal(q.payable, 56341.25);
  // empty the cash so the payout cannot be covered
  await h.req('POST', '/api/ledger', { kind: 'capital_out', entry_date: '2026-06-01', amount: (await cash()) - 100 }, owner);
  const low = await h.req('POST', `/api/deposits/${id}/withdraw`, { date: '2026-06-15' }, owner);
  assert.equal(low.status, 409);
  assert.equal(low.data.code, 'LOW_CASH');
  const ok = await h.req('POST', `/api/deposits/${id}/withdraw`, { date: '2026-06-15', allow_low_cash: true }, owner);
  assert.equal(ok.status, 201);
  assert.equal(ok.data.interest, 6341.25); // stops at maturity: 12 months of interest, not 17
});

test('list totals, void, and reversal rules', async () => {
  const c = await h.req('POST', '/api/deposits', body({ start_date: '2026-06-01' }), owner);
  const id = c.data.id;
  const dep = await h.req('POST', `/api/deposits/${id}/payments`, { paid_on: '2026-06-02', amount: 500 }, owner);
  assert.equal((await h.req('POST', `/api/deposits/${id}/void`, {}, owner)).status, 400); // has a deposit
  assert.equal((await h.req('POST', `/api/deposit-payments/${dep.data.id}/reverse`, { reason: 'ab' }, owner)).status, 400); // reason too short
  assert.equal((await h.req('POST', `/api/deposit-payments/${dep.data.id}/reverse`, { reason: 'Entered twice' }, owner)).status, 200);
  assert.equal((await h.req('POST', `/api/deposit-payments/${dep.data.id}/reverse`, { reason: 'Entered twice' }, owner)).status, 400); // already reversed
  assert.equal((await h.req('POST', `/api/deposits/${id}/void`, {}, owner)).status, 200);
  const list = (await h.req('GET', '/api/deposits', undefined, owner)).data;
  assert.ok(!list.plans.some((p) => p.id === id)); // void plans are hidden
  assert.ok(list.totals.active_count >= 1);
});

test('cash book: every deposit row is linked, and reversal removes it from the balance', async () => {
  const rows = (await h.req('GET', '/api/ledger?limit=500', undefined, owner)).data.entries;
  const dep = rows.filter((r) => r.kind === 'deposit_in' || r.kind === 'deposit_payout');
  assert.ok(dep.length >= 5);
  dep.forEach((r) => assert.equal(r.ref_type, 'dep_pay'));
  const pays = await h.db.all('SELECT id FROM deposit_payments');
  for (const r of dep) assert.ok(pays.some((p) => p.id === r.ref_id), 'ledger row without a deposit payment');
});

test('reports: interest paid to investors is a cost; dashboard shows money held', async () => {
  const c = await h.req('POST', '/api/deposits', body({ frequency: 'lumpsum', installment_amount: 20000, start_date: '2026-06-01', tenure_months: 12, interest_type: 'simple', rate: 12, early_exit_rate: 12 }), owner);
  await h.req('POST', '/api/ledger', { kind: 'capital_in', entry_date: '2026-06-02', amount: 100000 }, owner);
  const dash = (await h.req('GET', '/api/dashboard', undefined, owner)).data;
  assert.ok(dash.deposits.held >= 20000);
  const w = await h.req('POST', `/api/deposits/${c.data.id}/withdraw`, { date: '2026-06-15' }, owner);
  assert.equal(w.data.interest, 92.05); // 20000 x 12% x 14 / 365
  const r = (await h.req('GET', '/api/reports/summary?from=2026-06-10&to=2026-06-30', undefined, owner)).data;
  assert.ok(r.costs.deposit_interest >= 92.05);
  assert.ok(r.total_costs >= r.costs.deposit_interest);
});

test('early-exit rate defaults to the plan rate: no lock-in means interest keeps building', async () => {
  const c = await h.req('POST', '/api/deposits', body({ frequency: 'lumpsum', installment_amount: 10000, interest_type: 'simple', rate: 10, start_date: '2026-01-01', tenure_months: 24 }), owner);
  const d = (await h.req('GET', `/api/deposits/${c.data.id}`, undefined, owner)).data;
  assert.equal(d.plan.early_exit_rate, 10);
  assert.equal(d.plan.today.interest, d.plan.today.accrued);
  assert.ok(d.plan.today.interest > 400);
});

test('before the investor migration is applied, Today, Analytics and Reports still work', async () => {
  const g = await start({ today: '2026-06-15' });
  try {
    await g.addUser('o', 'owner');
    const t = await g.login('o');
    await g.db.run('DROP TABLE deposit_payments');
    await g.db.run('DROP TABLE deposit_plans');
    assert.equal((await g.req('GET', '/api/dashboard', undefined, t)).status, 200);
    assert.equal((await g.req('GET', '/api/analytics?months=6', undefined, t)).status, 200);
    assert.equal((await g.req('GET', '/api/reports/summary?from=2026-06-01&to=2026-06-30', undefined, t)).status, 200);
    const inv = await g.req('GET', '/api/deposits', undefined, t);
    assert.equal(inv.status, 503);
    assert.match(inv.data.error || inv.data.message || JSON.stringify(inv.data), /npm run migrate/);
  } finally { await g.close(); }
});
