'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { start } = require('./helpers/harness');

let h, owner, staff;
test.before(async () => {
  h = await start({ today: '2026-11-28' });
  await h.addUser('owner1', 'owner');
  await h.addUser('staff1', 'staff');
  owner = await h.login('owner1');
  staff = await h.login('staff1');
  await h.req('POST', '/api/ledger', { kind: 'capital_in', entry_date: '2026-01-01', amount: 500000 }, owner);
});
test.after(async () => { await h.close(); });

const loan = async (name, o = {}) => (await h.req('POST', '/api/loans', {
  new_party: { name, phone: '98' + String(Math.random()).slice(2, 10) }, type: 'emi_monthly', principal: 12000, rate: 2, tenure: 12, start_date: '2026-01-10', ...o,
}, owner)).data.id;
const pay = (id, amount, paid_on) => h.req('POST', `/api/loans/${id}/payments`, { amount, paid_on }, owner);

test('interest by customer: who paid how much in a month, totals match the summary', async () => {
  const a = await loan('Anita');
  const b = await loan('Bharat');
  const c = await loan('Chetan');
  await pay(a, 1240, '2026-11-05');
  await pay(a, 1240, '2026-11-20');
  await pay(b, 1240, '2026-11-10');
  await pay(c, 1240, '2026-10-30'); // outside the month

  const r = (await h.req('GET', '/api/reports/interest-by-customer?from=2026-11-01&to=2026-11-30', undefined, owner)).data;
  assert.deepEqual(r.customers.map((x) => x.name), ['Anita', 'Bharat']); // biggest first, Chetan not in November
  assert.equal(r.customers[0].payments, 2);
  assert.ok(r.customers[0].interest > r.customers[1].interest);
  assert.equal(r.customers[0].interest, r.customers[1].interest * 2);

  const s = (await h.req('GET', '/api/reports/summary?from=2026-11-01&to=2026-11-30', undefined, owner)).data;
  assert.equal(r.totals.interest, s.income.interest); // the table adds up to the report total
  assert.equal(r.totals.payments, 3);
});

test('interest by customer: a reversed payment disappears, other months and CSV work', async () => {
  const d = await loan('Dinesh');
  const p = await pay(d, 1240, '2026-09-10');
  let r = (await h.req('GET', '/api/reports/interest-by-customer?from=2026-09-01&to=2026-09-30', undefined, owner)).data;
  assert.ok(r.customers.some((x) => x.name === 'Dinesh'));
  await h.req('POST', `/api/payments/${p.data.id}/reverse`, { reason: 'Entered twice' }, owner);
  r = (await h.req('GET', '/api/reports/interest-by-customer?from=2026-09-01&to=2026-09-30', undefined, owner)).data;
  assert.ok(!r.customers.some((x) => x.name === 'Dinesh'));

  const csv = await h.req('GET', '/api/reports/interest-by-customer.csv?from=2026-11-01&to=2026-11-30', undefined, owner);
  assert.equal(csv.status, 200);
  assert.match(String(csv.raw || csv.data), /Anita/);
});

test('interest by customer: owner only', async () => {
  assert.equal((await h.req('GET', '/api/reports/interest-by-customer', undefined, staff)).status, 403);
});
