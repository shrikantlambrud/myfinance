'use strict';
const { check } = require('../lib/validate');
const { ownerOnly } = require('../lib/guards');
const { csv } = require('../lib/router');
const { toCsv } = require('../lib/csv');
const views = require('../services/views');
const { range, customerInterestMatrix, interestByCustomer, buildSummary } = require('../services/report-data');

module.exports = (router, { db }) => {
  router.get('/api/reports/interest-by-customer', ...ownerOnly, async (ctx) => {
    const q = check(ctx.query, { from: { t: 'date', def: null }, to: { t: 'date', def: null } });
    const { from, to } = range(q, ctx.today());
    return interestByCustomer(db, from, to);
  });

  router.get('/api/reports/interest-by-customer.csv', ...ownerOnly, async (ctx) => {
    const q = check(ctx.query, { from: { t: 'date', def: null }, to: { t: 'date', def: null } });
    const { from, to } = range(q, ctx.today());
    const r = await interestByCustomer(db, from, to);
    const rows = [['Customer', 'Payments', 'Interest received', 'Late fees and charges', 'Principal received', 'Total collected']];
    r.customers.forEach((c) => rows.push([c.name, c.payments, c.interest, c.other_income, c.principal, c.collected]));
    rows.push(['TOTAL', r.totals.payments, r.totals.interest, r.totals.other_income, r.totals.principal, r.totals.collected]);
    return csv(`interest_by_customer_${from}_to_${to}.csv`, toCsv(rows));
  });

  router.get('/api/reports/customer-interest', ...ownerOnly, async () => customerInterestMatrix(db));

  router.get('/api/reports/customer-interest.csv', ...ownerOnly, async (ctx) => {
    const { years, customers, grand_total, year_totals } = await customerInterestMatrix(db);
    const rows = [['Customer', ...years, 'All time']];
    customers.forEach((c) => rows.push([c.name, ...years.map((y) => c.years[y]), c.total]));
    rows.push(['TOTAL', ...years.map((y) => year_totals[y]), grand_total]);
    return csv(`customer_interest_${ctx.today()}.csv`, toCsv(rows));
  });

  router.get('/api/reports/summary', ...ownerOnly, async (ctx) => {
    const q = check(ctx.query, { from: { t: 'date', def: null }, to: { t: 'date', def: null } });
    const { from, to } = range(q, ctx.today());
    return buildSummary(db, from, to);
  });

  router.get('/api/reports/loans.csv', ...ownerOnly, async (ctx) => {
    const direction = ctx.query.direction === 'taken' ? 'taken' : 'given';
    const loans = await views.listLoans(db, { direction, limit: 0 }, ctx.today());
    const rows = [['Loan no', direction === 'given' ? 'Customer' : 'Lender', 'Phone', 'Type', 'Principal', 'Rate %', 'Start date', 'Status',
      'Total paid', 'Principal outstanding', 'Overdue amount', 'Overdue days', 'Next due date', 'Next due amount']];
    loans.forEach((c) => rows.push([
      c.loan_no, c.party.name, c.party.phone, c.type, c.principal, c.rate, c.start_date, c.status, c.total_paid, c.principal_outstanding,
      c.summary ? c.summary.overdue_amount : 0, c.summary ? c.summary.overdue_days : 0,
      c.summary && c.summary.next_due ? c.summary.next_due.due_date : '', c.summary && c.summary.next_due ? c.summary.next_due.amount : '',
    ]));
    return csv(`loans_${direction}_${ctx.today()}.csv`, toCsv(rows));
  });

  router.get('/api/reports/payments.csv', ...ownerOnly, async (ctx) => {
    const q = check(ctx.query, { from: { t: 'date', def: null }, to: { t: 'date', def: null } });
    const { from, to } = range(q, ctx.today());
    const rows = await db.all(
      `SELECT p.receipt_no, p.paid_on, l.loan_no, l.direction, pt.name, p.kind, p.amount, p.principal_part, p.interest_part, p.penalty_part, p.charge_part,
              p.pay_mode, p.ref_no, u.name AS by_name
       FROM payments p JOIN loans l ON l.id = p.loan_id JOIN parties pt ON pt.id = l.party_id LEFT JOIN users u ON u.id = p.received_by
       WHERE p.reversed_at IS NULL AND p.paid_on >= ? AND p.paid_on <= ? ORDER BY p.paid_on, p.id`, [from, to]);
    const out = [['Receipt', 'Date', 'Loan', 'Direction', 'Party', 'Kind', 'Amount', 'Principal', 'Interest', 'Late fee', 'Charge', 'Mode', 'Reference', 'Received by']];
    rows.forEach((r) => out.push([r.receipt_no, r.paid_on, r.loan_no, r.direction, r.name, r.kind, r.amount, r.principal_part, r.interest_part, r.penalty_part, r.charge_part, r.pay_mode, r.ref_no, r.by_name]));
    return csv(`payments_${from}_to_${to}.csv`, toCsv(out));
  });

  router.get('/api/reports/ledger.csv', ...ownerOnly, async (ctx) => {
    const q = check(ctx.query, { from: { t: 'date', def: null }, to: { t: 'date', def: null } });
    const { from, to } = range(q, ctx.today());
    const rows = await db.all(
      'SELECT entry_date, kind, direction, amount, note FROM ledger WHERE reversed_at IS NULL AND entry_date >= ? AND entry_date <= ? ORDER BY entry_date, id', [from, to]);
    const out = [['Date', 'Kind', 'In / Out', 'Amount', 'Note']];
    rows.forEach((r) => out.push([r.entry_date, r.kind, r.direction, r.amount, r.note]));
    return csv(`cashbook_${from}_to_${to}.csv`, toCsv(out));
  });
};
