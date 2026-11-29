'use strict';
// Shared report calculations. Used by the Reports API and by the Report Centre.
const { toPaise, fromPaise } = require('../engine/money');
const { ifTableExists } = require('./common');

const R = fromPaise;
const range = (q, today) => ({ from: q.from || today.slice(0, 8) + '01', to: q.to || today });

// Interest received per customer, broken down by calendar year, plus an all-time total.
// Grouped in JS (not SQL YEAR()) so this works the same on MySQL and the sqlite test adapter.
async function customerInterestMatrix(db) {
  const rows = await db.all(
    `SELECT pt.id AS party_id, pt.name AS customer, p.paid_on, p.interest_part
     FROM payments p JOIN loans l ON l.id = p.loan_id JOIN parties pt ON pt.id = l.party_id
     WHERE l.direction = 'given' AND p.reversed_at IS NULL`);
  const byCustomer = new Map();
  const years = new Set();
  for (const r of rows) {
    const year = r.paid_on.slice(0, 4);
    years.add(year);
    if (!byCustomer.has(r.party_id)) byCustomer.set(r.party_id, { name: r.customer, years: {}, total: 0 });
    const c = byCustomer.get(r.party_id);
    const paise = toPaise(r.interest_part);
    c.years[year] = (c.years[year] || 0) + paise;
    c.total += paise;
  }
  const yearList = [...years].sort();
  const customers = [...byCustomer.values()]
    .map((c) => ({ name: c.name, total: R(c.total), years: Object.fromEntries(yearList.map((y) => [y, R(c.years[y] || 0)])) }))
    .sort((a, b) => b.total - a.total);
  const yearTotals = Object.fromEntries(yearList.map((y) => [y, R(customers.reduce((t, c) => t + toPaise(c.years[y]), 0))]));
  return { years: yearList, customers, grand_total: R(customers.reduce((t, c) => t + toPaise(c.total), 0)), year_totals: yearTotals };
}

// Who paid how much in a period (customers only, money actually received). Sums match the Reports summary.
async function interestByCustomer(db, from, to) {
  const rows = await db.all(
    `SELECT pt.id AS party_id, pt.name AS name, COUNT(*) AS payments,
            COALESCE(SUM(p.interest_part), 0) AS interest, COALESCE(SUM(p.penalty_part), 0) AS penalty,
            COALESCE(SUM(p.charge_part), 0) AS charge, COALESCE(SUM(p.principal_part), 0) AS principal,
            COALESCE(SUM(p.amount), 0) AS amount
     FROM payments p JOIN loans l ON l.id = p.loan_id JOIN parties pt ON pt.id = l.party_id
     WHERE l.direction = 'given' AND p.reversed_at IS NULL AND p.paid_on >= ? AND p.paid_on <= ?
     GROUP BY pt.id, pt.name`, [from, to]);
  const customers = rows
    .map((r) => ({ party_id: r.party_id, name: r.name, payments: Number(r.payments), interest: Number(r.interest), other_income: R(toPaise(r.penalty) + toPaise(r.charge)), principal: Number(r.principal), collected: Number(r.amount) }))
    .filter((c) => c.interest > 0 || c.other_income > 0)
    .sort((a, b) => b.interest - a.interest || a.name.localeCompare(b.name));
  const sum = (k) => R(customers.reduce((t, c) => t + toPaise(c[k]), 0));
  return { from, to, customers, totals: { payments: customers.reduce((t, c) => t + c.payments, 0), interest: sum('interest'), other_income: sum('other_income'), principal: sum('principal'), collected: sum('collected') } };
}

// Income, costs, profit and activity for a period (cash basis: money actually received/paid in the period).
async function buildSummary(db, from, to) {
  const pay = async (direction) => db.get(
    `SELECT COALESCE(SUM(p.interest_part), 0) AS interest, COALESCE(SUM(p.penalty_part), 0) AS penalty,
            COALESCE(SUM(p.charge_part), 0) AS charge, COALESCE(SUM(p.amount), 0) AS amount, COUNT(*) AS n
     FROM payments p JOIN loans l ON l.id = p.loan_id
     WHERE l.direction = ? AND p.reversed_at IS NULL AND p.paid_on >= ? AND p.paid_on <= ?`, [direction, from, to]);
  const loans = async (direction) => db.get(
    `SELECT COALESCE(SUM(principal), 0) AS principal, COALESCE(SUM(processing_fee), 0) AS fees, COUNT(*) AS n
     FROM loans WHERE direction = ? AND status <> 'void' AND start_date >= ? AND start_date <= ?`, [direction, from, to]);
  const given = await pay('given'), taken = await pay('taken');
  const lg = await loans('given'), lt = await loans('taken');
  const invProfit = await db.get(
    `SELECT COALESCE(SUM(r.profit_part), 0) AS p FROM investment_returns r JOIN investments i ON i.id = r.investment_id
     WHERE r.reversed_at IS NULL AND i.deleted_at IS NULL AND r.returned_on >= ? AND r.returned_on <= ?`, [from, to]);
  const depInt = await ifTableExists(() => db.get(
    "SELECT COALESCE(SUM(interest_part), 0) AS i FROM deposit_payments WHERE kind = 'payout' AND reversed_at IS NULL AND paid_on >= ? AND paid_on <= ?", [from, to]), { i: 0 });
  const exp = await db.get(
    "SELECT COALESCE(SUM(amount), 0) AS e FROM ledger WHERE kind = 'expense' AND reversed_at IS NULL AND entry_date >= ? AND entry_date <= ?", [from, to]);

  const income = {
    interest: Number(given.interest), late_fees: Number(given.penalty), foreclosure_charges: Number(given.charge),
    processing_fees: Number(lg.fees), investment_profit: Number(invProfit.p),
  };
  const costs = {
    borrowing_interest: R(toPaise(taken.interest) + toPaise(taken.penalty) + toPaise(taken.charge)),
    borrowing_fees: Number(lt.fees), deposit_interest: Number(depInt.i), expenses: Number(exp.e),
  };
  const sum = (o) => R(Object.values(o).reduce((t, v) => t + toPaise(v), 0));
  return {
    from, to, income, total_income: sum(income), costs, total_costs: sum(costs),
    net_profit: R(toPaise(sum(income)) - toPaise(sum(costs))),
    activity: {
      loans_given: Number(lg.n), disbursed: Number(lg.principal), collected: Number(given.amount), payments_received: Number(given.n),
      loans_taken: Number(lt.n), borrowed: Number(lt.principal), repaid_to_lenders: Number(taken.amount),
    },
  };
}

module.exports = { range, customerInterestMatrix, interestByCustomer, buildSummary };
