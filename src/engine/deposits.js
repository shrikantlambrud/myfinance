'use strict';
// Investor-deposit maths. Pure functions, integer paise, dates are 'YYYY-MM-DD' strings.
//
// Rules (also shown to the owner in the app):
//  * Interest is worked out from the REAL date of every deposit, so late / missed / extra instalments are fine.
//  * Simple   : amount x rate x days / 365 on each deposit.
//  * Compound : interest is added to the balance every period (daily / monthly / yearly); leftover days after
//               the last full period earn simple interest on the grown balance.
//  * Interest stops growing at the maturity date.
//  * Lock-in is counted from the plan start date. Inside lock-in the money cannot be taken out
//    (the owner may override). After lock-in but before maturity the plan's early-exit rate applies
//    (0 = only the deposited money comes back). At or after maturity the full plan rate applies.

const { toPaise } = require('./money');
const { addDays, addMonths, diffDays } = require('./dates');

const FREQUENCIES = ['daily', 'monthly', 'yearly', 'lumpsum'];

// Interest in paise on one deposit from `from` up to `to`.
function accrueOne({ amountPaise, from, to, ratePct, type, compounding }) {
  const days = diffDays(from, to);
  if (!(days > 0) || !(amountPaise > 0) || !(ratePct > 0)) return 0;
  const r = ratePct / 100;
  if (type === 'simple') return Math.round((amountPaise * r * days) / 365);

  if (compounding === 'daily') {
    return Math.round(amountPaise * Math.pow(1 + r / 365, days)) - amountPaise;
  }
  const step = compounding === 'yearly' ? 12 : 1;
  const i = compounding === 'yearly' ? r : r / 12;
  // largest n such that from + n*step months <= to
  let n = Math.floor(days / (step * 31));
  while (addMonths(from, (n + 1) * step) <= to) n++;
  while (n > 0 && addMonths(from, n * step) > to) n--;
  const stub = diffDays(addMonths(from, n * step), to);
  const grown = amountPaise * Math.pow(1 + i, n);
  return Math.round(grown * (1 + (r * stub) / 365)) - amountPaise;
}

const lockInEnd = (plan) => (plan.lock_in_months > 0 ? addMonths(plan.start_date, plan.lock_in_months) : null);

// 'locked' | 'early' | 'matured' on a given day
function phaseOn(plan, date) {
  if (date >= plan.maturity_date) return 'matured';
  const lock = lockInEnd(plan);
  if (lock && date < lock) return 'locked';
  return 'early';
}

// deposits: [{ paid_on, amountPaise }]  (non-reversed deposits only)
function quote(plan, deposits, asOf) {
  const phase = phaseOn(plan, asOf);
  const upTo = asOf < plan.maturity_date ? asOf : plan.maturity_date;
  const ratePct = phase === 'matured' ? Number(plan.rate) : Number(plan.early_exit_rate || 0);
  let principal = 0;
  let interest = 0;
  let accrued = 0;
  for (const d of deposits) {
    if (d.paid_on > asOf) continue;
    principal += d.amountPaise;
    const base = { amountPaise: d.amountPaise, from: d.paid_on, to: upTo, type: plan.interest_type, compounding: plan.compounding };
    interest += accrueOne({ ...base, ratePct });
    accrued += accrueOne({ ...base, ratePct: Number(plan.rate) });
  }
  const lock = lockInEnd(plan);
  return {
    as_of: asOf, phase, rate_used: ratePct,
    principal, interest, payable: principal + interest, accrued, // accrued = earned so far at the full plan rate
    lock_in_ends: lock, can_withdraw: phase !== 'locked',
  };
}

// Due dates of the plan, in order. Lump sum has exactly one (the start date).
function schedule(plan) {
  const out = [];
  if (plan.frequency === 'lumpsum') return [plan.start_date];
  if (plan.frequency === 'daily') {
    const n = diffDays(plan.start_date, plan.maturity_date);
    for (let i = 0; i < n; i++) out.push(addDays(plan.start_date, i));
    return out;
  }
  const step = plan.frequency === 'yearly' ? 12 : 1;
  for (let i = 0; ; i++) {
    const d = addMonths(plan.start_date, i * step);
    if (d >= plan.maturity_date) break;
    out.push(d);
  }
  return out;
}

// What the investor ends up with if every instalment is paid on its due date and nothing is withdrawn early.
function projectMaturity(plan) {
  const amountPaise = toPaise(plan.installment_amount);
  const dates = schedule(plan);
  let interest = 0;
  for (const d of dates) {
    interest += accrueOne({ amountPaise, from: d, to: plan.maturity_date, ratePct: Number(plan.rate), type: plan.interest_type, compounding: plan.compounding });
  }
  const principal = amountPaise * dates.length;
  return { instalments: dates.length, principal, interest, payable: principal + interest };
}

module.exports = { FREQUENCIES, accrueOne, lockInEnd, phaseOn, quote, schedule, projectMaturity };
