'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers/harness');
const { buildXlsx } = require('../src/lib/xlsx');

let h, owner, staff, customerA, loanA, planId;
test.before(async () => {
  h = await start({ today: '2026-11-28' });
  await h.addUser('owner1', 'owner');
  await h.addUser('staff1', 'staff');
  owner = await h.login('owner1');
  staff = await h.login('staff1');
  await h.req('POST', '/api/ledger', { kind: 'capital_in', entry_date: '2026-01-01', amount: 900000 }, owner);
  const mk = async (name, o = {}) => (await h.req('POST', '/api/loans', { new_party: { name, phone: '98' + String(Math.random()).slice(2, 10) }, type: 'emi_monthly', principal: 12000, rate: 2, tenure: 12, start_date: '2026-01-10', ...o }, owner)).data;
  loanA = (await mk('Anita Shinde')).id;
  const b = await mk('Bharat Kale');
  await mk('Chetan Pawar', { type: 'interest_only', principal: 20000, rate: 3, start_date: '2026-06-01' });
  customerA = (await h.db.get("SELECT party_id FROM loans WHERE id = ?", [loanA])).party_id;
  const pay = (id, amount, paid_on) => h.req('POST', `/api/loans/${id}/payments`, { amount, paid_on }, owner);
  await pay(loanA, 1240, '2026-10-12'); await pay(loanA, 1240, '2026-11-05'); await pay(loanA, 1240, '2026-11-20'); await pay(b.id, 1240, '2026-11-10');
  await h.req('POST', '/api/ledger', { kind: 'expense', entry_date: '2026-11-15', amount: 800, note: 'Office rent' }, owner);
  await h.req('POST', '/api/loans', { direction: 'taken', new_party: { name: 'Suresh Financiers', phone: '9111111111' }, type: 'emi_monthly', principal: 100000, processing_fee: 1000, rate: 1.5, tenure: 10, start_date: '2026-03-01' }, owner);
  const inv = (await h.req('POST', '/api/parties', { name: 'Sunil Investor', phone: '9822011122' }, owner)).data.id;
  planId = (await h.req('POST', '/api/deposits', { party_id: inv, frequency: 'monthly', installment_amount: 500, rate: 12, interest_type: 'compound', compounding: 'monthly', start_date: '2026-06-01', tenure_months: 12, lock_in_months: 6, early_exit_rate: 6 }, owner)).data.id;
  await h.req('POST', `/api/deposits/${planId}/payments`, { paid_on: '2026-11-01', amount: 500 }, owner);
});
test.after(async () => { await h.close(); });

const run = async (id, extra = '', token = owner) => h.req('GET', `/api/report-center/run?id=${id}${extra}`, undefined, token);
const NOV = '&from=2026-11-01&to=2026-11-30';

test('catalogue lists the reports by group and is owner only', async () => {
  const c = await h.req('GET', '/api/report-center/catalog', undefined, owner);
  assert.equal(c.status, 200);
  assert.ok(c.data.reports.length >= 13);
  assert.deepEqual([...new Set(c.data.reports.map((r) => r.group))], ['Profit and money', 'Customers and collections', 'Loans', 'Investors']);
  c.data.reports.forEach((r) => { assert.ok(r.title && r.description && ['range', 'asof', 'party', 'none'].includes(r.params)); });
  assert.equal((await h.req('GET', '/api/report-center/catalog', undefined, staff)).status, 403);
  assert.equal((await run('profit-loss', '', staff)).status, 403);
});

test('every report runs and returns a well-formed table whose totals add up', async () => {
  const c = (await h.req('GET', '/api/report-center/catalog', undefined, owner)).data.reports;
  for (const r of c) {
    const extra = r.params === 'range' ? NOV : r.params === 'party' ? `&party_id=${customerA}` : '';
    const res = await run(r.id, extra);
    assert.equal(res.status, 200, `${r.id}: ${JSON.stringify(res.data)}`);
    const d = res.data;
    assert.ok(d.title && d.business && d.subtitle !== undefined && Array.isArray(d.columns) && Array.isArray(d.rows), r.id);
    const keys = new Set(d.columns.map((x) => x.key));
    d.columns.forEach((x) => assert.ok(['text', 'int', 'money', 'date', 'percent'].includes(x.type), `${r.id}.${x.key}`));
    d.rows.forEach((row) => Object.keys(row).filter((k) => k !== '_style').forEach((k) => assert.ok(keys.has(k), `${r.id}: row key ${k} is not a column`)));
    if (d.totals) {
      for (const c2 of d.columns.filter((x) => x.type === 'money' || x.type === 'int')) {
        if (typeof d.totals[c2.key] !== 'number') continue;
        const sum = d.rows.filter((row) => !row._style).reduce((t, row) => t + (Number(row[c2.key]) || 0), 0);
        if (r.id === 'customer-year-interest' || r.id === 'cash-book') continue; // checked separately
        assert.ok(Math.abs(sum - d.totals[c2.key]) < 0.011, `${r.id}.${c2.key}: rows add to ${sum}, totals say ${d.totals[c2.key]}`);
      }
    }
  }
});

test('profit and loss, interest by customer and collections agree with the existing summary', async () => {
  const s = (await h.req('GET', `/api/reports/summary?from=2026-11-01&to=2026-11-30`, undefined, owner)).data;
  const pl = (await run('profit-loss', NOV)).data;
  const find = (label) => pl.rows.find((r) => r.item === label).amount;
  assert.equal(find('Total income'), s.total_income);
  assert.equal(find('Total costs'), s.total_costs);
  assert.equal(find(s.net_profit >= 0 ? 'Net profit' : 'Net loss'), s.net_profit);
  assert.equal(find('Expenses'), 800);

  const ic = (await run('interest-by-customer', NOV)).data;
  assert.equal(ic.totals.interest, s.income.interest);
  assert.deepEqual(ic.rows.map((r) => r.customer), ['Anita Shinde', 'Bharat Kale']);

  const col = (await run('collections', NOV)).data;
  assert.equal(col.totals.total, s.activity.collected);
  assert.equal(col.rows.length, 3);
  const day = (await run('daily-collection', NOV)).data;
  assert.equal(day.totals.total, col.totals.total);
  assert.equal(day.rows.length, 3); // 5, 10 and 20 Nov
});

test('cash book: opening + in - out = closing, and the closing matches the cash in hand', async () => {
  const cb = (await run('cash-book', '&from=2026-01-01&to=2026-11-28')).data;
  const open = cb.rows[0], close = cb.rows[cb.rows.length - 1];
  assert.equal(open.type, 'Opening balance');
  assert.equal(close.type, 'Closing balance');
  assert.ok(Math.abs(open.balance + cb.totals.money_in - cb.totals.money_out - close.balance) < 0.011);
  const cash = (await h.req('GET', '/api/ledger', undefined, owner)).data.cash;
  assert.equal(close.balance, cash);
  // a later window starts from the earlier closing balance
  const nov = (await run('cash-book', NOV)).data;
  const before = (await run('cash-book', '&from=2026-01-01&to=2026-10-31')).data;
  assert.equal(nov.rows[0].balance, before.rows[before.rows.length - 1].balance);
});

test('all-loans register lists every loan with its status', async () => {
  const r = (await run('loans-register')).data;
  assert.equal(r.rows.length, 3);
  assert.ok(r.rows.every((x) => x.status === 'active'));
  assert.equal(r.totals.principal, 12000 + 12000 + 20000);
});

test('outstanding, overdue, loans given, borrowed money and customer statement', async () => {
  const out = (await run('outstanding')).data;
  assert.equal(out.rows.length, 3);
  assert.ok(out.totals.outstanding > 0 && out.totals.overdue >= 0);
  const od = (await run('overdue')).data;
  od.rows.forEach((r) => { assert.ok(r.overdue > 0 && r.days >= 0); });
  assert.deepEqual(od.rows.map((r) => r.days), [...od.rows.map((r) => r.days)].sort((a, b) => b - a)); // longest first
  assert.ok(od.rows.length <= out.rows.length);

  const lg = (await run('loans-given', '&from=2026-06-01&to=2026-06-30')).data;
  assert.deepEqual(lg.rows.map((r) => r.customer), ['Chetan Pawar']);
  assert.equal(lg.totals.principal, 20000);

  const bm = (await run('borrowed-money')).data;
  assert.equal(bm.rows.length, 1);
  assert.equal(bm.rows[0].lender, 'Suresh Financiers');

  const st = (await run('customer-statement', `&party_id=${customerA}`)).data;
  assert.match(st.subtitle, /Anita Shinde/);
  assert.equal(st.totals.given, 12000);
  assert.equal(st.totals.received, 3720); // three payments of 1,240
  assert.equal(st.rows[0].entry.startsWith('Loan given'), true);
  assert.equal((await run('customer-statement')).status, 400);
  assert.equal((await run('customer-statement', '&party_id=99999')).status, 404);
});

test('investor deposits report shows active plans with what is payable today', async () => {
  const d = (await run('investor-deposits')).data;
  assert.equal(d.rows.length, 1);
  assert.equal(d.rows[0].investor, 'Sunil Investor');
  assert.equal(d.rows[0].deposited, 500);
  assert.ok(d.rows[0].interest > 0);
  assert.equal(d.totals.deposited, 500);
});

test('input checks: unknown report, wrong dates', async () => {
  assert.equal((await run('nope')).status, 404);
  assert.equal((await h.req('GET', '/api/report-center/run', undefined, owner)).status, 400);
  const bad = await run('collections', '&from=2026-11-30&to=2026-11-01');
  assert.equal(bad.status, 400);
  assert.ok(bad.data.fields.from);
});

/* -------- Excel -------- */
function unzip(buf) {
  const files = {};
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--;
  assert.ok(end >= 0, 'zip end record');
  const n = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const size = buf.readUInt32LE(p + 24), nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), com = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(off + 26), lExtra = buf.readUInt16LE(off + 28);
    files[name] = buf.subarray(off + 30 + lNameLen + lExtra, off + 30 + lNameLen + lExtra + size);
    p += 46 + nameLen + extra + com;
  }
  return files;
}

test('Excel export: a real .xlsx with numbers, dates and a totals row', async () => {
  const res = await fetch(`${h.base}/api/report-center/export.xlsx?id=interest-by-customer${NOV}`, { headers: { Authorization: `Bearer ${owner}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /spreadsheetml\.sheet/);
  assert.match(res.headers.get('content-disposition'), /interest-by-customer_2026-11-01_to_2026-11-30\.xlsx/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const f = unzip(buf);
  assert.deepEqual(Object.keys(f).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']);
  const sheet = f['xl/worksheets/sheet1.xml'].toString('utf8');
  assert.match(sheet, /Anita Shinde/);
  assert.match(sheet, /Bharat Kale/);
  assert.match(sheet, /<pane ySplit="5"/); // header row stays visible
  assert.match(sheet, /<v>720<\/v>|<v>480<\/v>/); // interest is a number, not text
  const unauth = await fetch(`${h.base}/api/report-center/export.xlsx?id=collections`);
  assert.equal(unauth.status, 401);
});

test('Excel writer: dates become real dates, text is escaped, Marathi names survive', () => {
  const doc = { business: 'KS & Co', title: 'T', subtitle: 's', generated_on: '2026-11-28', columns: [{ key: 'a', label: 'Name', type: 'text' }, { key: 'd', label: 'Date', type: 'date' }, { key: 'm', label: 'Amt', type: 'money' }],
    rows: [{ a: 'आनंद <पाटील> & "Sons"', d: '2026-11-05', m: 1234.5 }], totals: { a: 'Total', m: 1234.5 } };
  const f = unzip(buildXlsx(doc));
  const s = f['xl/worksheets/sheet1.xml'].toString('utf8');
  assert.match(s, /आनंद &lt;पाटील&gt; &amp; &quot;Sons&quot;/);
  assert.match(s, /<v>46331<\/v>/); // 5 Nov 2026 as an Excel date serial
  assert.match(s, /<v>1234.5<\/v>/);
});
