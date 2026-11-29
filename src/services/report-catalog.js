'use strict';
// Report Centre: every report is a small function that returns one standard table document,
//   { id, title, subtitle, columns: [{ key, label, type }], rows: [{ ... , _style? }], totals }
// column type: text | int | money | date | percent.   row _style: 'head' (section heading) | 'total' | 'muted'.
// The same document feeds the on-screen table, the Excel file and the print / PDF page.
const { toPaise, fromPaise } = require('../engine/money');
const views = require('./views');
const { getSettings, ifTableExists } = require('./common');
const { customerInterestMatrix, interestByCustomer, buildSummary } = require('./report-data');

const R = fromPaise;
const sumOf = (rows, key) => R(rows.reduce((t, r) => t + toPaise(r[key] || 0), 0));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => (d ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : '');
const LOAN_TYPE = { interest_only: 'Interest only', emi_monthly: 'Monthly EMI', emi_daily: 'Daily EMI' };
const MODE = { cash: 'Cash', upi: 'UPI', bank: 'Bank', cheque: 'Cheque', other: 'Other' };
const KIND = {
  capital_in: 'Capital added', capital_out: 'Capital withdrawn', loan_disbursement: 'Loan given', loan_repayment: 'Repayment received',
  borrowing_in: 'Money borrowed', borrowing_repayment: 'Repaid to lender', investment_out: 'Investment made', investment_return: 'Investment return',
  deposit_in: 'Investor deposit', deposit_payout: 'Paid to investor', expense: 'Expense', other_in: 'Other income',
};
const col = (key, label, type = 'text') => ({ key, label, type });
const periodText = (p) => `${fmtDate(p.from)} to ${fmtDate(p.to)}`;
const asOfText = (p) => `As on ${fmtDate(p.to)}`;

const REPORTS = [
  /* ------------------------------ profit and money ------------------------------ */
  {
    id: 'profit-loss', group: 'Profit and money', title: 'Profit and loss', params: 'range',
    description: 'Money received and paid out in the period, and what is left as profit.',
    async run(db, p) {
      const s = await buildSummary(db, p.from, p.to);
      const rows = [
        { item: 'Income', _style: 'head' },
        { item: 'Interest received', amount: s.income.interest },
        { item: 'Late fees', amount: s.income.late_fees },
        { item: 'Foreclosure charges', amount: s.income.foreclosure_charges },
        { item: 'Processing fees', amount: s.income.processing_fees },
        { item: 'Investment profit', amount: s.income.investment_profit },
        { item: 'Total income', amount: s.total_income, _style: 'total' },
        { item: 'Costs', _style: 'head' },
        { item: 'Interest paid on borrowings', amount: s.costs.borrowing_interest },
        { item: 'Fees on borrowings', amount: s.costs.borrowing_fees },
        { item: 'Interest paid to investors', amount: s.costs.deposit_interest },
        { item: 'Expenses', amount: s.costs.expenses },
        { item: 'Total costs', amount: s.total_costs, _style: 'total' },
        { item: s.net_profit >= 0 ? 'Net profit' : 'Net loss', amount: s.net_profit, _style: 'total' },
        { item: 'Activity', _style: 'head' },
        { item: 'Loans given', amount: s.activity.disbursed, note: `${s.activity.loans_given} loans` },
        { item: 'Collected from customers', amount: s.activity.collected, note: `${s.activity.payments_received} payments` },
        { item: 'Money borrowed', amount: s.activity.borrowed, note: `${s.activity.loans_taken} loans` },
        { item: 'Repaid to lenders', amount: s.activity.repaid_to_lenders },
      ];
      return { subtitle: periodText(p), columns: [col('item', 'Item'), col('amount', 'Amount', 'money'), col('note', 'Note')], rows, totals: null };
    },
  },
  {
    id: 'cash-book', group: 'Profit and money', title: 'Cash book', params: 'range',
    description: 'Every rupee in and out, with the balance after each entry.',
    async run(db, p) {
      const open = await db.get(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS b FROM ledger WHERE reversed_at IS NULL AND entry_date < ?`, [p.from]);
      const entries = await db.all(
        `SELECT entry_date, kind, direction, amount, note FROM ledger WHERE reversed_at IS NULL AND entry_date >= ? AND entry_date <= ? ORDER BY entry_date, id`, [p.from, p.to]);
      let bal = toPaise(open.b);
      const rows = [{ date: p.from, type: 'Opening balance', details: '', money_in: null, money_out: null, balance: R(bal), _style: 'muted' }];
      let tin = 0, tout = 0;
      for (const e of entries) {
        const a = toPaise(e.amount);
        if (e.direction === 'in') { bal += a; tin += a; } else { bal -= a; tout += a; }
        rows.push({ date: e.entry_date, type: KIND[e.kind] || e.kind, details: e.note || '', money_in: e.direction === 'in' ? R(a) : null, money_out: e.direction === 'out' ? R(a) : null, balance: R(bal) });
      }
      rows.push({ date: p.to, type: 'Closing balance', details: '', money_in: null, money_out: null, balance: R(bal), _style: 'total' });
      return {
        subtitle: periodText(p),
        columns: [col('date', 'Date', 'date'), col('type', 'Type'), col('details', 'Details'), col('money_in', 'Money in', 'money'), col('money_out', 'Money out', 'money'), col('balance', 'Balance', 'money')],
        rows, totals: { type: 'Total', money_in: R(tin), money_out: R(tout) },
      };
    },
  },

  /* ------------------------------ customers and collections ------------------------------ */
  {
    id: 'interest-by-customer', group: 'Customers and collections', title: 'Interest received - who paid how much', params: 'range',
    description: 'Interest collected from each customer in the period, biggest first.',
    async run(db, p) {
      const r = await interestByCustomer(db, p.from, p.to);
      const rows = r.customers.map((c) => ({
        customer: c.name, payments: c.payments, interest: c.interest, other: c.other_income,
        share: r.totals.interest ? Math.round((c.interest / r.totals.interest) * 1000) / 10 : 0,
      }));
      return {
        subtitle: periodText(p),
        columns: [col('customer', 'Customer'), col('payments', 'Payments', 'int'), col('interest', 'Interest', 'money'), col('other', 'Late fees and charges', 'money'), col('share', 'Share of interest', 'percent')],
        rows, totals: { customer: 'Total', payments: r.totals.payments, interest: r.totals.interest, other: r.totals.other_income, share: rows.length ? 100 : 0 },
      };
    },
  },
  {
    id: 'collections', group: 'Customers and collections', title: 'Payments received', params: 'range',
    description: 'Every payment received from customers, with the principal / interest split.',
    async run(db, p) {
      const pays = await db.all(
        `SELECT p.paid_on, p.receipt_no, p.pay_mode, p.principal_part, p.interest_part, p.penalty_part, p.charge_part, p.amount, l.loan_no, pt.name
         FROM payments p JOIN loans l ON l.id = p.loan_id JOIN parties pt ON pt.id = l.party_id
         WHERE l.direction = 'given' AND p.reversed_at IS NULL AND p.paid_on >= ? AND p.paid_on <= ? ORDER BY p.paid_on, p.id`, [p.from, p.to]);
      const rows = pays.map((x) => ({
        date: x.paid_on, receipt: x.receipt_no, customer: x.name, loan: x.loan_no, mode: MODE[x.pay_mode] || x.pay_mode,
        principal: Number(x.principal_part), interest: Number(x.interest_part), other: R(toPaise(x.penalty_part) + toPaise(x.charge_part)), total: Number(x.amount),
      }));
      return {
        subtitle: periodText(p),
        columns: [col('date', 'Date', 'date'), col('receipt', 'Receipt'), col('customer', 'Customer'), col('loan', 'Loan'), col('mode', 'Mode'),
          col('principal', 'Principal', 'money'), col('interest', 'Interest', 'money'), col('other', 'Late fees and charges', 'money'), col('total', 'Total', 'money')],
        rows, totals: { date: null, customer: `${rows.length} payments`, principal: sumOf(rows, 'principal'), interest: sumOf(rows, 'interest'), other: sumOf(rows, 'other'), total: sumOf(rows, 'total') },
      };
    },
  },
  {
    id: 'daily-collection', group: 'Customers and collections', title: 'Day-wise collection', params: 'range',
    description: 'How much was collected on each day. Handy to match with the cash in hand.',
    async run(db, p) {
      const days = await db.all(
        `SELECT p.paid_on AS d, COUNT(*) AS n, SUM(p.principal_part) AS pr, SUM(p.interest_part) AS it, SUM(p.penalty_part) AS pe, SUM(p.charge_part) AS ch, SUM(p.amount) AS am
         FROM payments p JOIN loans l ON l.id = p.loan_id
         WHERE l.direction = 'given' AND p.reversed_at IS NULL AND p.paid_on >= ? AND p.paid_on <= ? GROUP BY p.paid_on ORDER BY p.paid_on`, [p.from, p.to]);
      const rows = days.map((x) => ({ date: x.d, payments: Number(x.n), principal: Number(x.pr), interest: Number(x.it), other: R(toPaise(x.pe) + toPaise(x.ch)), total: Number(x.am) }));
      return {
        subtitle: periodText(p),
        columns: [col('date', 'Date', 'date'), col('payments', 'Payments', 'int'), col('principal', 'Principal', 'money'), col('interest', 'Interest', 'money'), col('other', 'Late fees and charges', 'money'), col('total', 'Total collected', 'money')],
        rows, totals: { date: null, payments: rows.reduce((t, r) => t + r.payments, 0), principal: sumOf(rows, 'principal'), interest: sumOf(rows, 'interest'), other: sumOf(rows, 'other'), total: sumOf(rows, 'total') },
      };
    },
  },
  {
    id: 'customer-year-interest', group: 'Customers and collections', title: 'Interest by customer and year', params: 'none',
    description: 'Interest received from each customer, year by year, for all time.',
    async run(db) {
      const m = await customerInterestMatrix(db);
      const rows = m.customers.map((c) => ({ customer: c.name, ...Object.fromEntries(m.years.map((y) => ['y' + y, c.years[y]])), all: c.total }));
      return {
        subtitle: 'All time',
        columns: [col('customer', 'Customer'), ...m.years.map((y) => col('y' + y, y, 'money')), col('all', 'All time', 'money')],
        rows, totals: { customer: 'Total', ...Object.fromEntries(m.years.map((y) => ['y' + y, m.year_totals[y]])), all: m.grand_total },
      };
    },
  },
  {
    id: 'customer-statement', group: 'Customers and collections', title: 'Customer statement', params: 'party',
    description: 'Everything one customer was given and paid back, loan by loan.',
    async run(db, p) {
      const party = await db.get('SELECT id, name, phone FROM parties WHERE id = ?', [p.party_id]);
      if (!party) return null;
      const loans = await db.all("SELECT * FROM loans WHERE party_id = ? AND direction = 'given' AND status <> 'void' ORDER BY start_date, id", [party.id]);
      const pays = await db.all(
        `SELECT p.*, l.loan_no FROM payments p JOIN loans l ON l.id = p.loan_id
         WHERE l.party_id = ? AND l.direction = 'given' AND l.status <> 'void' AND p.reversed_at IS NULL ORDER BY p.paid_on, p.id`, [party.id]);
      const rows = [];
      loans.forEach((l) => rows.push({ date: l.start_date, loan: l.loan_no, entry: `Loan given (${LOAN_TYPE[l.type] || l.type}, ${Number(l.rate)}%, ${l.status})`, given: Number(l.principal), _o: 0 }));
      pays.forEach((x) => rows.push({
        date: x.paid_on, loan: x.loan_no, entry: `Payment ${x.receipt_no || ''} (${MODE[x.pay_mode] || x.pay_mode})`.replace('  ', ' '), received: Number(x.amount),
        principal: Number(x.principal_part), interest: Number(x.interest_part), other: R(toPaise(x.penalty_part) + toPaise(x.charge_part)), _o: 1,
      }));
      rows.sort((a, b) => a.date.localeCompare(b.date) || a._o - b._o);
      rows.forEach((r) => delete r._o);
      return {
        subtitle: `${party.name}${party.phone ? ' - ' + party.phone : ''}`,
        columns: [col('date', 'Date', 'date'), col('loan', 'Loan'), col('entry', 'Entry'), col('given', 'Given', 'money'), col('received', 'Received', 'money'),
          col('principal', 'Principal part', 'money'), col('interest', 'Interest part', 'money'), col('other', 'Late fees and charges', 'money')],
        rows, totals: { date: null, entry: 'Total', given: sumOf(rows, 'given'), received: sumOf(rows, 'received'), principal: sumOf(rows, 'principal'), interest: sumOf(rows, 'interest'), other: sumOf(rows, 'other') },
      };
    },
  },

  /* ------------------------------ loans ------------------------------ */
  {
    id: 'loans-given', group: 'Loans', title: 'Loans given', params: 'range',
    description: 'Loans started in the period: amount, fee and what actually went out.',
    async run(db, p) {
      const ls = await db.all(
        `SELECT l.*, pt.name FROM loans l JOIN parties pt ON pt.id = l.party_id
         WHERE l.direction = 'given' AND l.status <> 'void' AND l.start_date >= ? AND l.start_date <= ? ORDER BY l.start_date, l.id`, [p.from, p.to]);
      const rows = ls.map((l) => ({
        date: l.start_date, loan: l.loan_no, customer: l.name, type: LOAN_TYPE[l.type] || l.type, principal: Number(l.principal), fee: Number(l.processing_fee),
        net: R(toPaise(l.principal) - toPaise(l.processing_fee)), rate: `${Number(l.rate)}%`, status: l.status,
      }));
      return {
        subtitle: periodText(p),
        columns: [col('date', 'Start date', 'date'), col('loan', 'Loan'), col('customer', 'Customer'), col('type', 'Type'), col('principal', 'Principal', 'money'),
          col('fee', 'Processing fee', 'money'), col('net', 'Given in hand', 'money'), col('rate', 'Rate'), col('status', 'Status')],
        rows, totals: { date: null, customer: `${rows.length} loans`, principal: sumOf(rows, 'principal'), fee: sumOf(rows, 'fee'), net: sumOf(rows, 'net') },
      };
    },
  },
  {
    id: 'outstanding', group: 'Loans', title: 'Outstanding loans', params: 'asof',
    description: 'All running loans: how much principal is still to come back and what is overdue.',
    async run(db, p) {
      const cards = await views.listLoans(db, { direction: 'given', status: 'active', limit: 0 }, p.to);
      cards.sort((a, b) => a.party.name.localeCompare(b.party.name) || a.id - b.id);
      const rows = cards.map((c) => ({
        customer: c.party.name, phone: c.party.phone || '', loan: c.loan_no, type: LOAN_TYPE[c.type] || c.type, start: c.start_date, principal: c.principal,
        outstanding: c.principal_outstanding, overdue: c.summary ? c.summary.overdue_amount : 0, days: c.summary ? c.summary.overdue_days : 0,
        next: c.summary && c.summary.next_due ? c.summary.next_due.due_date : null,
      }));
      return {
        subtitle: asOfText(p),
        columns: [col('customer', 'Customer'), col('phone', 'Phone'), col('loan', 'Loan'), col('type', 'Type'), col('start', 'Start date', 'date'), col('principal', 'Principal', 'money'),
          col('outstanding', 'Principal outstanding', 'money'), col('overdue', 'Overdue amount', 'money'), col('days', 'Overdue days', 'int'), col('next', 'Next due', 'date')],
        rows, totals: { customer: `${rows.length} loans`, principal: sumOf(rows, 'principal'), outstanding: sumOf(rows, 'outstanding'), overdue: sumOf(rows, 'overdue') },
      };
    },
  },
  {
    id: 'overdue', group: 'Loans', title: 'Overdue list', params: 'asof',
    description: 'Customers who are behind on payments, longest overdue first.',
    async run(db, p) {
      const cards = await views.listLoans(db, { direction: 'given', status: 'overdue', limit: 0 }, p.to);
      cards.sort((a, b) => b.summary.overdue_days - a.summary.overdue_days || a.party.name.localeCompare(b.party.name));
      const rows = cards.map((c) => ({
        customer: c.party.name, phone: c.party.phone || '', loan: c.loan_no, type: LOAN_TYPE[c.type] || c.type, overdue: c.summary.overdue_amount, days: c.summary.overdue_days,
        outstanding: c.principal_outstanding, next: c.summary.next_due ? c.summary.next_due.due_date : null,
      }));
      return {
        subtitle: asOfText(p),
        columns: [col('customer', 'Customer'), col('phone', 'Phone'), col('loan', 'Loan'), col('type', 'Type'), col('overdue', 'Overdue amount', 'money'), col('days', 'Overdue days', 'int'),
          col('outstanding', 'Principal outstanding', 'money'), col('next', 'Next due', 'date')],
        rows, totals: { customer: `${rows.length} loans`, overdue: sumOf(rows, 'overdue'), outstanding: sumOf(rows, 'outstanding') },
      };
    },
  },
  {
    id: 'loans-register', group: 'Loans', title: 'All loans (any status)', params: 'asof',
    description: 'Every loan ever given, running or closed, with what was paid back.',
    async run(db, p) {
      const cards = await views.listLoans(db, { direction: 'given', limit: 0 }, p.to);
      cards.sort((a, b) => a.start_date.localeCompare(b.start_date) || a.id - b.id);
      const rows = cards.filter((c) => c.status !== 'void').map((c) => ({
        loan: c.loan_no, customer: c.party.name, type: LOAN_TYPE[c.type] || c.type, start: c.start_date, principal: c.principal, rate: `${c.rate}%`,
        status: c.status, paid: c.total_paid, outstanding: c.principal_outstanding,
      }));
      return {
        subtitle: asOfText(p),
        columns: [col('loan', 'Loan'), col('customer', 'Customer'), col('type', 'Type'), col('start', 'Start date', 'date'), col('principal', 'Principal', 'money'), col('rate', 'Rate'),
          col('status', 'Status'), col('paid', 'Total paid', 'money'), col('outstanding', 'Principal outstanding', 'money')],
        rows, totals: { loan: null, customer: `${rows.length} loans`, principal: sumOf(rows, 'principal'), paid: sumOf(rows, 'paid'), outstanding: sumOf(rows, 'outstanding') },
      };
    },
  },
  {
    id: 'borrowed-money', group: 'Loans', title: 'Borrowed money', params: 'asof',
    description: 'Money you borrowed from lenders and how much is still to be repaid.',
    async run(db, p) {
      const cards = await views.listLoans(db, { direction: 'taken', limit: 0 }, p.to);
      cards.sort((a, b) => a.start_date.localeCompare(b.start_date) || a.id - b.id);
      const rows = cards.filter((c) => c.status !== 'void').map((c) => ({
        loan: c.loan_no, lender: c.party.name, start: c.start_date, principal: c.principal, rate: `${c.rate}%`, outstanding: c.principal_outstanding, paid: c.total_paid, status: c.status,
      }));
      return {
        subtitle: asOfText(p),
        columns: [col('loan', 'Loan'), col('lender', 'Lender'), col('start', 'Start date', 'date'), col('principal', 'Principal', 'money'), col('rate', 'Rate'),
          col('outstanding', 'Principal outstanding', 'money'), col('paid', 'Total repaid', 'money'), col('status', 'Status')],
        rows, totals: { loan: null, lender: `${rows.length} loans`, principal: sumOf(rows, 'principal'), outstanding: sumOf(rows, 'outstanding'), paid: sumOf(rows, 'paid') },
      };
    },
  },

  /* ------------------------------ investors ------------------------------ */
  {
    id: 'investor-deposits', group: 'Investors', title: 'Investor deposits', params: 'asof',
    description: 'Money held for investors: what was deposited, interest earned and what is payable.',
    async run(db, p) {
      const { loadPlans } = require('../routes/deposits');
      const all = (await loadPlans(db, p.to)) || [];
      const plans = all.filter((x) => x.status === 'active').sort((a, b) => a.party_name.localeCompare(b.party_name) || a.id - b.id);
      const PER = { daily: 'per day', monthly: 'per month', yearly: 'per year', lumpsum: 'lump sum' };
      const rows = plans.map((x) => ({
        investor: x.party_name, plan: x.plan_no, terms: `${x.frequency === 'lumpsum' ? '' : x.installment_amount + ' '}${PER[x.frequency]}`.trim(),
        rate: `${x.rate}% ${x.interest_type === 'simple' ? 'simple' : 'compound'}`, lock: x.lock_in_months > 0 ? `${x.lock_in_months} months` : 'None', matures: x.maturity_date,
        deposited: x.deposited, interest: x.today.accrued, payable: x.today.payable,
      }));
      return {
        subtitle: `${asOfText(p)} - active plans`,
        columns: [col('investor', 'Investor'), col('plan', 'Plan'), col('terms', 'Deposit'), col('rate', 'Rate'), col('lock', 'Lock-in'), col('matures', 'Matures on', 'date'),
          col('deposited', 'Deposited', 'money'), col('interest', 'Interest so far', 'money'), col('payable', 'Payable if closed', 'money')],
        rows, totals: { investor: `${rows.length} plans`, deposited: sumOf(rows, 'deposited'), interest: sumOf(rows, 'interest'), payable: sumOf(rows, 'payable') },
      };
    },
  },
];

const BY_ID = new Map(REPORTS.map((r) => [r.id, r]));
const catalog = () => REPORTS.map(({ id, group, title, description, params }) => ({ id, group, title, description, params }));

// params: { from, to, party_id } already validated. Returns the standard document, or null when the report id/party is unknown.
async function runReport(db, id, params, today) {
  const def = BY_ID.get(id);
  if (!def) return null;
  const p = { from: params.from, to: params.to, party_id: params.party_id };
  if (def.params === 'asof') p.to = params.to || today;
  const doc = await def.run(db, p);
  if (!doc) return null;
  const settings = await getSettings(db);
  return { id, title: def.title, business: settings.business_name, generated_on: today, ...doc };
}

module.exports = { catalog, runReport, REPORTS, fmtDate };
