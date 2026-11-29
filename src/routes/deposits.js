'use strict';
// Investor deposits: SIP (daily / monthly / yearly) and lump sum, each plan with its own rate,
// simple-or-compound choice and optional lock-in. Owner only (this is borrowed money).
const { check } = require('../lib/validate');
const { ownerOnly } = require('../lib/guards');
const { created } = require('../lib/router');
const { badRequest, notFound, HttpError } = require('../lib/errors');
const { toPaise, fromPaise } = require('../engine/money');
const { addMonths } = require('../engine/dates');
const D = require('../engine/deposits');
const { ifTableExists, pad, envOf, audit, addLedger, reverseLedgerFor, availableCashPaise } = require('../services/common');

const R = fromPaise;
const fieldError = (field, message) => badRequest(message, { fields: { [field]: message } });

const PLAN_FIELDS = {
  frequency: { t: 'enum', values: D.FREQUENCIES, req: true, label: 'Plan type' },
  installment_amount: { t: 'num', req: true, min: 1, max: 1000000000, label: 'Amount' },
  rate: { t: 'num', req: true, min: 0.01, max: 100, label: 'Interest rate' },
  interest_type: { t: 'enum', values: ['simple', 'compound'], def: 'compound', label: 'Interest type' },
  compounding: { t: 'enum', values: ['daily', 'monthly', 'yearly'], def: 'monthly', label: 'Compounding' },
  start_date: { t: 'date', req: true, label: 'Start date' },
  tenure_months: { t: 'int', req: true, min: 1, max: 240, label: 'Duration (months)' },
  lock_in_months: { t: 'int', min: 0, max: 240, def: 0, label: 'Lock-in (months)' },
  early_exit_rate: { t: 'num', min: 0, max: 100, def: null, label: 'Early-exit rate' },
};
const PAY_FIELDS = {
  pay_mode: { t: 'enum', values: ['cash', 'upi', 'bank', 'cheque', 'other'], def: 'cash' },
  ref_no: { t: 'str', max: 60 }, note: { t: 'str', max: 300 },
};

// Turn a validated body into the plan terms (and check the rules between fields).
function buildTerms(b, today) {
  if (b.lock_in_months > b.tenure_months) throw fieldError('lock_in_months', 'Lock-in cannot be longer than the plan');
  if (b.early_exit_rate == null) b.early_exit_rate = b.rate; // default: no penalty for taking money out early
  if (b.early_exit_rate > b.rate) throw fieldError('early_exit_rate', 'Early-exit rate cannot be more than the plan rate');
  if (b.frequency === 'lumpsum' && b.start_date > today) throw fieldError('start_date', 'A lump sum cannot start in the future');
  return {
    frequency: b.frequency, installment_amount: b.installment_amount, rate: b.rate, interest_type: b.interest_type,
    compounding: b.interest_type === 'compound' ? b.compounding : 'monthly',
    start_date: b.start_date, tenure_months: b.tenure_months, maturity_date: addMonths(b.start_date, b.tenure_months),
    lock_in_months: b.lock_in_months, early_exit_rate: b.early_exit_rate,
  };
}

const projection = (plan) => {
  const p = D.projectMaturity(plan);
  return { instalments: p.instalments, principal: R(p.principal), interest: R(p.interest), payable: R(p.payable) };
};

function present(plan, payments, today) {
  const deps = payments.filter((p) => p.kind === 'deposit' && !p.reversed_at);
  const payout = payments.find((p) => p.kind === 'payout' && !p.reversed_at) || null;
  const planRow = { ...plan, rate: Number(plan.rate), early_exit_rate: Number(plan.early_exit_rate), installment_amount: Number(plan.installment_amount) };
  const sched = D.schedule(planRow);
  const out = {
    id: plan.id, plan_no: plan.plan_no, party_id: plan.party_id, party_name: plan.party_name, party_phone: plan.party_phone,
    frequency: plan.frequency, installment_amount: planRow.installment_amount, rate: planRow.rate,
    interest_type: plan.interest_type, compounding: plan.compounding, start_date: plan.start_date,
    tenure_months: plan.tenure_months, maturity_date: plan.maturity_date, lock_in_months: plan.lock_in_months,
    lock_in_ends: D.lockInEnd(plan), early_exit_rate: planRow.early_exit_rate, status: plan.status, closed_on: plan.closed_on, note: plan.note,
    deposited: R(deps.reduce((s, p) => s + toPaise(p.amount), 0)),
    deposits_count: deps.length, expected_count: sched.length,
    due_so_far: sched.filter((d) => d <= today).length,
    next_due: plan.status === 'active' && deps.length < sched.length ? sched[deps.length] : null,
    paid_out: payout ? Number(payout.amount) : 0,
  };
  out.missed = plan.frequency === 'lumpsum' ? 0 : Math.max(0, out.due_so_far - out.deposits_count);
  if (plan.status === 'active') {
    const q = D.quote(planRow, deps.map((p) => ({ paid_on: p.paid_on, amountPaise: toPaise(p.amount) })), today);
    out.today = { phase: q.phase, rate_used: q.rate_used, principal: R(q.principal), interest: R(q.interest), accrued: R(q.accrued), payable: R(q.payable), can_withdraw: q.can_withdraw, lock_in_ends: q.lock_in_ends };
    out.matured = today >= plan.maturity_date;
  }
  return out;
}

const PLAN_SELECT = `SELECT d.*, pt.name AS party_name, pt.phone AS party_phone FROM deposit_plans d JOIN parties pt ON pt.id = d.party_id`;

async function paymentsByPlan(db, ids) {
  const map = new Map(ids.map((i) => [i, []]));
  if (!ids.length) return map;
  const rows = await db.all(`SELECT * FROM deposit_payments WHERE plan_id IN (${ids.map(() => '?').join(',')}) ORDER BY paid_on, id`, ids);
  rows.forEach((r) => map.get(r.plan_id).push(r));
  return map;
}

async function insertDeposit(tx, env, plan, { paid_on, amount, pay_mode, ref_no, note }) {
  const paise = toPaise(amount);
  const r = await tx.run(
    `INSERT INTO deposit_payments (plan_id, kind, paid_on, amount, principal_part, interest_part, pay_mode, ref_no, note, created_by, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [plan.id, 'deposit', paid_on, R(paise), R(paise), 0, pay_mode || 'cash', ref_no || null, note || null, env.user.id, env.now()]);
  await tx.run('UPDATE deposit_payments SET receipt_no = ? WHERE id = ?', ['DR' + pad(r.insertId), r.insertId]);
  await addLedger(tx, env, { date: paid_on, kind: 'deposit_in', direction: 'in', amountPaise: paise, refType: 'dep_pay', refId: r.insertId, note: `Deposit from ${plan.party_name} (${plan.plan_no || 'new plan'})` });
  return r.insertId;
}

// All plans (not voided) as the screens show them on `today`. Returns null when the investor tables do not exist yet.
async function loadPlans(db, today) {
  const plans = await ifTableExists(() => db.all(`${PLAN_SELECT} WHERE d.status <> 'void' ORDER BY d.id DESC`), null);
  if (plans === null) return null;
  const pays = await paymentsByPlan(db, plans.map((p) => p.id));
  return plans.map((p) => present(p, pays.get(p.id), today));
}

module.exports = (router, { db }) => {
  router.get('/api/deposits', ...ownerOnly, async (ctx) => {
    const today = ctx.today();
    const list = await loadPlans(db, today);
    if (list === null) throw new HttpError(503, 'The investor tables are not created in the database yet. Run "npm run migrate" on the server, then reload.');
    const active = list.filter((p) => p.status === 'active');
    return {
      plans: list,
      totals: {
        active_count: active.length,
        held: R(active.reduce((s, p) => s + toPaise(p.today.principal), 0)),
        interest_accrued: R(active.reduce((s, p) => s + toPaise(p.today.accrued), 0)),
        owed_if_closed_today: R(active.reduce((s, p) => s + toPaise(p.today.payable), 0)),
      },
    };
  });

  // What would this plan give at maturity? (no data is saved)
  router.post('/api/deposits/preview', ...ownerOnly, async (ctx) => {
    const b = check(ctx.body, PLAN_FIELDS);
    const terms = buildTerms(b, ctx.today());
    return { maturity_date: terms.maturity_date, lock_in_ends: D.lockInEnd(terms), projection: projection(terms) };
  });

  router.post('/api/deposits', ...ownerOnly, async (ctx) => {
    const b = check(ctx.body, { party_id: { t: 'int', req: true, min: 1, label: 'Investor' }, ...PLAN_FIELDS, ...PAY_FIELDS });
    const env = envOf(ctx);
    const terms = buildTerms(b, ctx.today());
    const id = await db.tx(async (tx) => {
      const party = await tx.get('SELECT * FROM parties WHERE id = ? AND is_active = 1', [b.party_id]);
      if (!party) throw fieldError('party_id', 'Choose an investor from your customers');
      const r = await tx.run(
        `INSERT INTO deposit_plans (party_id, frequency, installment_amount, rate, interest_type, compounding, start_date, tenure_months,
           maturity_date, lock_in_months, early_exit_rate, status, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [party.id, terms.frequency, terms.installment_amount, terms.rate, terms.interest_type, terms.compounding, terms.start_date, terms.tenure_months,
          terms.maturity_date, terms.lock_in_months, terms.early_exit_rate, 'active', b.note || null, env.user.id, env.now()]);
      const planNo = 'DP' + pad(r.insertId);
      await tx.run('UPDATE deposit_plans SET plan_no = ? WHERE id = ?', [planNo, r.insertId]);
      if (terms.frequency === 'lumpsum') {
        await insertDeposit(tx, env, { id: r.insertId, party_name: party.name, plan_no: planNo },
          { paid_on: terms.start_date, amount: terms.installment_amount, pay_mode: b.pay_mode, ref_no: b.ref_no, note: 'Lump sum' });
      }
      await audit(tx, env, 'deposit.create', 'deposit', r.insertId, { party: party.name, frequency: terms.frequency, amount: terms.installment_amount, rate: terms.rate, type: terms.interest_type, lock_in: terms.lock_in_months });
      return r.insertId;
    });
    return created({ id });
  });

  router.get('/api/deposits/:id', ...ownerOnly, async (ctx) => {
    const plan = await db.get(`${PLAN_SELECT} WHERE d.id = ?`, [Number(ctx.params.id)]);
    if (!plan) throw notFound('Deposit plan not found');
    const pays = (await paymentsByPlan(db, [plan.id])).get(plan.id);
    const planRow = { ...plan, rate: Number(plan.rate), installment_amount: Number(plan.installment_amount), early_exit_rate: Number(plan.early_exit_rate) };
    return {
      plan: present(plan, pays, ctx.today()),
      projection: projection(planRow),
      payments: pays.slice().reverse().map((p) => ({
        id: p.id, receipt_no: p.receipt_no, kind: p.kind, paid_on: p.paid_on, amount: Number(p.amount), principal_part: Number(p.principal_part),
        interest_part: Number(p.interest_part), pay_mode: p.pay_mode, ref_no: p.ref_no, note: p.note, reversed_at: p.reversed_at, reverse_reason: p.reverse_reason,
      })),
    };
  });

  // Withdrawal quote for any date (used by the "Pay out" screen)
  router.get('/api/deposits/:id/quote', ...ownerOnly, async (ctx) => {
    const q = check(ctx.query, { date: { t: 'date', def: null } });
    const date = q.date || ctx.today();
    const plan = await db.get(`${PLAN_SELECT} WHERE d.id = ?`, [Number(ctx.params.id)]);
    if (!plan) throw notFound('Deposit plan not found');
    const pays = (await paymentsByPlan(db, [plan.id])).get(plan.id).filter((p) => p.kind === 'deposit' && !p.reversed_at);
    const x = D.quote({ ...plan, rate: Number(plan.rate), early_exit_rate: Number(plan.early_exit_rate) }, pays.map((p) => ({ paid_on: p.paid_on, amountPaise: toPaise(p.amount) })), date);
    return { as_of: x.as_of, phase: x.phase, rate_used: x.rate_used, principal: R(x.principal), interest: R(x.interest), accrued: R(x.accrued), payable: R(x.payable), can_withdraw: x.can_withdraw, lock_in_ends: x.lock_in_ends };
  });

  router.post('/api/deposits/:id/payments', ...ownerOnly, async (ctx) => {
    const b = check(ctx.body, {
      paid_on: { t: 'date', req: true, label: 'Date' },
      amount: { t: 'num', req: true, min: 1, max: 1000000000, label: 'Amount' }, ...PAY_FIELDS,
    });
    const env = envOf(ctx);
    const id = await db.tx(async (tx) => {
      const plan = await tx.get(`${PLAN_SELECT} WHERE d.id = ?`, [Number(ctx.params.id)]);
      if (!plan) throw notFound('Deposit plan not found');
      if (plan.status !== 'active') throw badRequest('This plan is closed');
      if (b.paid_on > ctx.today()) throw fieldError('paid_on', 'Date cannot be in the future');
      if (b.paid_on < plan.start_date) throw fieldError('paid_on', 'Date is before the plan start date');
      if (b.paid_on >= plan.maturity_date) throw fieldError('paid_on', 'This plan has matured. No more deposits can be added');
      if (plan.frequency === 'lumpsum') throw badRequest('A lump-sum plan is funded once, when it is created');
      const pid = await insertDeposit(tx, env, plan, b);
      await audit(tx, env, 'deposit.pay', 'deposit', plan.id, { amount: b.amount, paid_on: b.paid_on });
      return pid;
    });
    return created({ id });
  });

  // Pay the investor back (principal + interest) and close the plan.
  router.post('/api/deposits/:id/withdraw', ...ownerOnly, async (ctx) => {
    const b = check(ctx.body, {
      date: { t: 'date', req: true, label: 'Date' }, allow_locked: { t: 'bool' }, allow_low_cash: { t: 'bool' }, ...PAY_FIELDS,
    });
    const env = envOf(ctx);
    const out = await db.tx(async (tx) => {
      const plan = await tx.get(`${PLAN_SELECT} WHERE d.id = ?`, [Number(ctx.params.id)]);
      if (!plan) throw notFound('Deposit plan not found');
      if (plan.status !== 'active') throw badRequest('This plan is already closed');
      if (b.date > ctx.today()) throw fieldError('date', 'Date cannot be in the future');
      if (b.date < plan.start_date) throw fieldError('date', 'Date is before the plan start date');
      const deps = (await tx.all('SELECT * FROM deposit_payments WHERE plan_id = ? AND kind = ? AND reversed_at IS NULL ORDER BY paid_on, id', [plan.id, 'deposit']));
      if (!deps.length) throw badRequest('Nothing has been deposited yet. Void the plan instead.');
      const last = deps[deps.length - 1].paid_on;
      if (b.date < last) throw fieldError('date', `A deposit was received on ${last}. Pay-out date cannot be earlier.`);
      const q = D.quote({ ...plan, rate: Number(plan.rate), early_exit_rate: Number(plan.early_exit_rate) }, deps.map((p) => ({ paid_on: p.paid_on, amountPaise: toPaise(p.amount) })), b.date);
      if (q.phase === 'locked' && !b.allow_locked) {
        throw new HttpError(409, `This plan is locked until ${q.lock_in_ends}. Confirm to pay out early anyway.`, { code: 'LOCKED', lock_in_ends: q.lock_in_ends });
      }
      if (!b.allow_low_cash) {
        const cash = await availableCashPaise(tx);
        if (q.payable > cash) {
          throw new HttpError(409, `Available cash is only ₹${R(cash).toLocaleString('en-IN')}. Add capital first, or confirm to continue anyway.`, { code: 'LOW_CASH', available: R(cash), needed: R(q.payable) });
        }
      }
      const r = await tx.run(
        `INSERT INTO deposit_payments (plan_id, kind, paid_on, amount, principal_part, interest_part, pay_mode, ref_no, note, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [plan.id, 'payout', b.date, R(q.payable), R(q.principal), R(q.interest), b.pay_mode || 'cash', b.ref_no || null,
          b.note || (q.phase === 'matured' ? 'Matured payout' : 'Early payout'), env.user.id, env.now()]);
      await tx.run('UPDATE deposit_payments SET receipt_no = ? WHERE id = ?', ['DR' + pad(r.insertId), r.insertId]);
      await addLedger(tx, env, { date: b.date, kind: 'deposit_payout', direction: 'out', amountPaise: q.payable, refType: 'dep_pay', refId: r.insertId, note: `Paid to ${plan.party_name} (${plan.plan_no})` });
      await tx.run("UPDATE deposit_plans SET status = 'closed', closed_on = ? WHERE id = ?", [b.date, plan.id]);
      await audit(tx, env, 'deposit.withdraw', 'deposit', plan.id, { date: b.date, principal: R(q.principal), interest: R(q.interest), phase: q.phase });
      return { id: r.insertId, paid: R(q.payable), principal: R(q.principal), interest: R(q.interest), phase: q.phase };
    });
    return created(out);
  });

  router.post('/api/deposit-payments/:id/reverse', ...ownerOnly, async (ctx) => {
    const b = check(ctx.body, { reason: { t: 'str', req: true, min: 3, max: 300, label: 'Reason' } });
    const env = envOf(ctx);
    const id = Number(ctx.params.id);
    await db.tx(async (tx) => {
      const p = await tx.get('SELECT * FROM deposit_payments WHERE id = ?', [id]);
      if (!p) throw notFound('Entry not found');
      if (p.reversed_at) throw badRequest('Already reversed');
      const plan = await tx.get('SELECT * FROM deposit_plans WHERE id = ?', [p.plan_id]);
      if (p.kind === 'deposit' && plan.status !== 'active') throw badRequest('This plan is closed. Reverse the pay-out first.');
      await tx.run('UPDATE deposit_payments SET reversed_at = ?, reversed_by = ?, reverse_reason = ? WHERE id = ?', [env.now(), env.user.id, b.reason, id]);
      await reverseLedgerFor(tx, env, 'dep_pay', id);
      if (p.kind === 'payout') await tx.run("UPDATE deposit_plans SET status = 'active', closed_on = NULL WHERE id = ?", [plan.id]);
      await audit(tx, env, 'deposit.reverse', 'deposit', plan.id, { receipt: p.receipt_no, kind: p.kind, amount: Number(p.amount), reason: b.reason });
    });
    return { ok: true };
  });

  // A plan entered by mistake (nothing received yet, or everything already reversed)
  router.post('/api/deposits/:id/void', ...ownerOnly, async (ctx) => {
    const env = envOf(ctx);
    await db.tx(async (tx) => {
      const plan = await tx.get('SELECT * FROM deposit_plans WHERE id = ?', [Number(ctx.params.id)]);
      if (!plan) throw notFound('Deposit plan not found');
      if (plan.status !== 'active') throw badRequest('Only active plans can be voided');
      const n = await tx.get('SELECT COUNT(*) AS n FROM deposit_payments WHERE plan_id = ? AND reversed_at IS NULL', [plan.id]);
      if (Number(n.n) > 0) throw badRequest('This plan has deposits. Reverse them first, then void the plan.');
      await tx.run("UPDATE deposit_plans SET status = 'void' WHERE id = ?", [plan.id]);
      await audit(tx, env, 'deposit.void', 'deposit', plan.id, { plan: plan.plan_no });
    });
    return { ok: true };
  });
};

module.exports.loadPlans = loadPlans;
