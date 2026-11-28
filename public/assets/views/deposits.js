// Investor deposits: SIP (daily / monthly / yearly) and lump sum. Each plan has its own rate,
// simple-or-compound choice and optional lock-in.
import { get, post, ApiError } from '../api.js';
import {
  h, mount, inr, fmtDate, todayLocal, badge, icon, on, toast, openSheet, confirmSheet, readForm, showErrors, clearErrors,
  numOrNull, strOrNull, busy, debounce,
} from '../ui.js';
import { state } from '../state.js';

const FREQ = { daily: 'Daily', monthly: 'Monthly', yearly: 'Yearly', lumpsum: 'Lump sum' };
const PER = { daily: 'per day', monthly: 'per month', yearly: 'per year', lumpsum: '' };
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank transfer'], ['cheque', 'Cheque'], ['other', 'Other']];
const modeSelect = (id) => h`<select id="${id}" name="pay_mode">${MODES.map(([v, l]) => h`<option value="${v}">${l}</option>`)}</select>`;

const planLine = (p) => (p.frequency === 'lumpsum' ? `${inr(p.installment_amount)} lump sum` : `${inr(p.installment_amount)} ${PER[p.frequency]}`);
const rateLine = (p) => `${p.rate}% p.a. ${p.interest_type === 'simple' ? 'simple' : `compound (${p.compounding})`}`;
const lockLine = (p) => (p.lock_in_months > 0 ? `Locked ${p.lock_in_months} months (until ${fmtDate(p.lock_in_ends)})` : 'No lock-in');

function statusBadge(p) {
  if (p.status === 'closed') return badge('closed', 'Closed');
  if (p.status !== 'active') return badge(p.status);
  if (p.matured) return badge('due', 'Matured');
  if (p.today.phase === 'locked') return badge('partial', 'Locked');
  return badge('active');
}

/* ---------------- list ---------------- */
export async function list(root) {
  const { plans, totals } = await get('/api/deposits');
  mount(root, h`
    <div class="page-head"><div><h1>Investor deposits</h1><div class="sub">Daily, monthly, yearly or lump-sum money that investors keep with you</div></div>
      <button class="btn" data-action="dep-new">${icon.plus} New plan</button></div>
    <div class="strip">
      <div><div class="k">Active plans</div><div class="v">${totals.active_count}</div></div>
      <div><div class="k">Money held</div><div class="v">${inr(totals.held)}</div><div class="s">Deposited by investors</div></div>
      <div><div class="k">Interest so far</div><div class="v">${inr(totals.interest_accrued)}</div><div class="s">Earned so far at each plan's rate</div></div>
      <div><div class="k">Owed if all closed today</div><div class="v">${inr(totals.owed_if_closed_today)}</div></div></div>
    <div style="height:18px"></div>
    <section class="section">
      ${plans.length ? h`<div class="tbl-wrap"><table class="tbl stackable"><thead><tr><th>Investor</th><th>Plan</th><th>Rate</th><th class="r">Deposited</th><th class="r">Interest so far</th><th>Status</th></tr></thead><tbody>
        ${plans.map((p) => h`<tr class="click" data-action="dep-open" data-id="${p.id}"><td class="first name" data-label="Investor">${p.party_name}<div class="sub">${p.plan_no}</div></td>
          <td data-label="Plan">${planLine(p)}<div class="sub">${FREQ[p.frequency]} · until ${fmtDate(p.maturity_date)}</div></td>
          <td data-label="Rate">${rateLine(p)}<div class="sub">${lockLine(p)}</div></td>
          <td class="r num" data-label="Deposited">${inr(p.deposited)}${p.missed > 0 && p.status === 'active' ? h`<div class="sub neg">${p.missed} due, not received</div>` : ''}</td>
          <td class="r num pos" data-label="Interest so far">${p.status === 'active' ? inr(p.today.accrued) : inr(p.paid_out - p.deposited)}</td>
          <td data-label="Status">${statusBadge(p)}</td></tr>`)}</tbody></table></div>`
    : h`<div class="empty"><strong>No investor plans yet</strong>Add a plan when someone gives you money to keep for interest. Every plan has its own rate and lock-in.</div>`}
    </section>`);
}

/* ---------------- new plan ---------------- */
on('dep-new', async () => {
  const { parties } = await get('/api/parties?kind=customer');
  const sheet = openSheet({
    title: 'New investor plan', wide: true,
    body: h`<form id="dp" class="form-grid" novalidate>
      <div class="field full"><label for="dp-p">Investor</label><select id="dp-p" name="party_id"><option value="">Choose…</option><option value="new">+ New investor</option>
        ${parties.map((p) => h`<option value="${p.id}">${p.name}${p.phone ? ' · ' + p.phone : ''}</option>`)}</select></div>
      <div class="field" data-newp hidden><label for="dp-nn">Investor name</label><input id="dp-nn" name="new_name" type="text" maxlength="120"></div>
      <div class="field" data-newp hidden><label for="dp-np">Phone</label><input id="dp-np" name="new_phone" type="tel" maxlength="20" inputmode="tel"></div>
      <div class="field full"><label>Plan type</label><div class="segmented" id="dp-freq">${Object.entries(FREQ).map(([k, l]) => h`<button type="button" data-v="${k}" aria-pressed="${String(k === 'monthly')}">${l}</button>`)}</div><input type="hidden" name="frequency" value="monthly"></div>
      <div class="field"><label for="dp-a" id="dp-al">Amount per month</label><div class="input-affix"><span>₹</span><input id="dp-a" name="installment_amount" type="number" inputmode="decimal" min="1" step="0.01"></div></div>
      <div class="field"><label for="dp-r">Interest rate (% per year)</label><input id="dp-r" name="rate" type="number" inputmode="decimal" min="0.01" max="100" step="0.01" placeholder="e.g. 12"></div>
      <div class="field full"><label>Interest type</label><div class="segmented" id="dp-type"><button type="button" data-v="compound" aria-pressed="true">Compound (interest on interest)</button><button type="button" data-v="simple" aria-pressed="false">Simple (on deposits only)</button></div><input type="hidden" name="interest_type" value="compound"></div>
      <div class="field" id="dp-compf"><label for="dp-c">Compounded</label><select id="dp-c" name="compounding"><option value="monthly">Every month</option><option value="daily">Every day</option><option value="yearly">Every year</option></select></div>
      <div class="field"><label for="dp-s">Start date</label><input id="dp-s" name="start_date" type="date" value="${todayLocal()}"></div>
      <div class="field"><label for="dp-t">Duration (months)</label><input id="dp-t" name="tenure_months" type="number" inputmode="numeric" min="1" max="240" value="12"></div>
      <div class="field"><label for="dp-l">Lock-in (months, 0 = no lock-in)</label><input id="dp-l" name="lock_in_months" type="number" inputmode="numeric" min="0" max="240" value="0"></div>
      <div class="field"><label for="dp-e">Rate if taken out before maturity (% p.a.)</label><input id="dp-e" name="early_exit_rate" type="number" inputmode="decimal" min="0" max="100" step="0.01" placeholder="same as plan rate"><div class="hint">Empty = same as the plan rate (no penalty). 0 = only the deposited money comes back.</div></div>
      <div class="field" id="dp-lumpf" hidden><label for="dp-m">Received by</label>${modeSelect('dp-m')}</div>
      <div class="field full"><label for="dp-n">Note</label><input id="dp-n" name="note" type="text" maxlength="300"></div>
      <div class="full"><div class="notice info" id="dp-prev" aria-live="polite">Fill in the amount and rate to see what the investor gets at maturity.</div></div></form>`,
    footer: h`<button class="btn secondary" data-sheet-close>Cancel</button><button class="btn" id="dp-go">Save plan</button>`,
  });
  const form = sheet.el.querySelector('#dp');
  const set = (name, v) => { form.querySelector(`[name="${name}"]`).value = v; };
  const planBody = () => {
    const f = readForm(form);
    return {
      frequency: f.frequency, installment_amount: numOrNull(f.installment_amount), rate: numOrNull(f.rate), interest_type: f.interest_type,
      compounding: f.compounding, start_date: f.start_date, tenure_months: numOrNull(f.tenure_months),
      lock_in_months: numOrNull(f.lock_in_months) || 0, early_exit_rate: numOrNull(f.early_exit_rate),
    };
  };
  const prev = sheet.el.querySelector('#dp-prev');
  const refresh = debounce(async () => {
    const b = planBody();
    if (!b.installment_amount || !b.rate || !b.tenure_months || !b.start_date) { prev.className = 'notice info'; prev.textContent = 'Fill in the amount and rate to see what the investor gets at maturity.'; return; }
    try {
      const r = await post('/api/deposits/preview', b);
      const p = r.projection;
      prev.className = 'notice good';
      prev.textContent = `Matures on ${fmtDate(r.maturity_date)}. If every instalment is paid on time: ${inr(p.principal)} deposited + ${inr(p.interest)} interest = ${inr(p.payable)}.` +
        (r.lock_in_ends ? ` Locked until ${fmtDate(r.lock_in_ends)}.` : ' No lock-in.');
    } catch (err) {
      prev.className = 'notice bad'; prev.textContent = err.message;
    }
  }, 350);
  const syncType = () => {
    const f = readForm(form);
    form.querySelector('#dp-al').textContent = f.frequency === 'lumpsum' ? 'Lump sum amount' : `Amount ${PER[f.frequency]}`;
    form.querySelector('#dp-compf').hidden = f.interest_type !== 'compound';
    form.querySelector('#dp-lumpf').hidden = f.frequency !== 'lumpsum';
    refresh();
  };
  const seg = (id, name) => sheet.el.querySelector(id).addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    sheet.el.querySelectorAll(`${id} button`).forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    set(name, b.dataset.v); syncType();
  });
  seg('#dp-freq', 'frequency'); seg('#dp-type', 'interest_type');
  form.addEventListener('input', refresh);
  form.querySelector('#dp-p').addEventListener('change', (e) => form.querySelectorAll('[data-newp]').forEach((x) => { x.hidden = e.target.value !== 'new'; }));
  syncType();

  sheet.el.querySelector('#dp-go').addEventListener('click', async (e) => {
    clearErrors(form);
    const f = readForm(form);
    busy(e.target, true);
    try {
      let party_id = numOrNull(f.party_id);
      if (f.party_id === 'new') {
        if (!f.new_name) { busy(e.target, false); showErrors(form, { new_name: 'Enter the investor name' }); return; }
        party_id = (await post('/api/parties', { name: f.new_name, phone: strOrNull(f.new_phone) })).id;
      }
      await post('/api/deposits', { ...planBody(), party_id, pay_mode: f.pay_mode || 'cash', note: strOrNull(f.note) });
      sheet.close(); toast('Plan saved'); state.rerender();
    } catch (err) {
      busy(e.target, false);
      if (err instanceof ApiError && err.fields && showErrors(form, err.fields)) return;
      toast(err.message, 'error');
    }
  });
});

/* ---------------- plan detail ---------------- */
on('dep-open', async (el) => openPlan(el.dataset.id));

async function openPlan(id) {
  const { plan: p, projection, payments } = await get(`/api/deposits/${id}`);
  const active = p.status === 'active';
  const hasLive = payments.some((x) => !x.reversed_at);
  const sheet = openSheet({
    title: `${p.party_name} · ${p.plan_no}`, wide: true,
    body: h`<div class="stack">
      <div class="facts">
        <div><div class="k">Plan</div><div class="v">${planLine(p)}</div><div class="s faint">${FREQ[p.frequency]}, ${p.tenure_months} months</div></div>
        <div><div class="k">Interest</div><div class="v">${rateLine(p)}</div></div>
        <div><div class="k">Lock-in</div><div class="v">${lockLine(p)}</div></div>
        <div><div class="k">If taken out before maturity</div><div class="v">${p.early_exit_rate === p.rate ? 'Same rate, no penalty' : `${p.early_exit_rate}% p.a.`}</div>${p.lock_in_months > 0 ? h`<div class="s faint">applies after the lock-in</div>` : ''}</div>
        <div><div class="k">Matures on</div><div class="v">${fmtDate(p.maturity_date)}</div></div>
        <div><div class="k">Deposited</div><div class="v num">${inr(p.deposited)}</div><div class="s faint">${p.frequency === 'lumpsum' ? '' : `${p.deposits_count} of ${p.expected_count} instalments`}</div></div>
        ${active ? h`<div><div class="k">Interest earned so far</div><div class="v num pos">${inr(p.today.accrued)}</div><div class="s faint">at the plan rate</div></div>
          <div><div class="k">Payable if closed today</div><div class="v num">${inr(p.today.payable)}</div><div class="s faint">at ${p.today.rate_used}% p.a. today</div></div>`
        : h`<div><div class="k">Paid out</div><div class="v num">${inr(p.paid_out)}</div><div class="s faint">on ${fmtDate(p.closed_on)}</div></div>`}
        <div><div class="k">At maturity (if all paid on time)</div><div class="v num">${inr(projection.payable)}</div><div class="s faint">${inr(projection.interest)} interest</div></div></div>
      ${active && p.today.phase === 'locked' ? h`<div class="notice">Locked until ${fmtDate(p.today.lock_in_ends)}. The money cannot be paid out before that unless you override it.</div>` : ''}
      ${active && p.missed > 0 ? h`<div class="notice bad">${p.missed} instalment(s) due so far have not been received.${p.next_due ? ` Next one: ${fmtDate(p.next_due)}.` : ''}</div>` : ''}
      <div class="row between"><h3>Entries</h3><div class="row">
        ${active && p.frequency !== 'lumpsum' && !p.matured ? h`<button class="btn small" id="dp-add">${icon.plus} Add deposit</button>` : ''}
        ${active && hasLive ? h`<button class="btn small good" id="dp-out">Pay out</button>` : ''}</div></div>
      ${payments.length ? h`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Date</th><th>Receipt</th><th class="r">Amount</th><th></th></tr></thead><tbody>
        ${payments.map((x) => h`<tr class="${x.reversed_at ? 'is-waived' : ''}"><td>${fmtDate(x.paid_on)}<div class="sub">${x.kind === 'payout' ? `Paid out (${inr(x.principal_part)} + ${inr(x.interest_part)} interest)` : 'Deposit'}${x.note ? ' · ' + x.note : ''}</div></td>
          <td>${x.receipt_no}</td><td class="r num">${x.kind === 'payout' ? '−' : ''}${inr(x.amount)}</td>
          <td class="r">${x.reversed_at ? badge('overdue', 'Reversed') : (x.kind === 'payout' || active ? h`<button class="btn quiet small neg" data-rev="${x.id}">Reverse</button>` : '')}</td></tr>`)}</tbody></table></div>`
      : h`<p class="muted">Nothing received yet.</p>`}
      ${active && !hasLive ? h`<div><button class="btn quiet small neg" id="dp-void">Cancel this plan</button></div>` : ''}</div>`,
  });
  const reload = () => { sheet.close(); state.rerender(); };
  const q = (s) => sheet.el.querySelector(s);
  if (q('#dp-add')) q('#dp-add').addEventListener('click', () => { sheet.close(); addDeposit(p); });
  if (q('#dp-out')) q('#dp-out').addEventListener('click', () => { sheet.close(); payOut(p); });
  if (q('#dp-void')) q('#dp-void').addEventListener('click', async () => {
    if (!(await confirmSheet({ title: 'Cancel this plan?', message: 'No money has been received, so nothing changes in the cash book.', confirmLabel: 'Cancel plan', danger: true }))) return;
    await post(`/api/deposits/${id}/void`); toast('Plan cancelled'); reload();
  });
  sheet.el.querySelectorAll('[data-rev]').forEach((b) => b.addEventListener('click', () => reverse(b.dataset.rev, reload)));
}

function reverse(paymentId, done) {
  const sheet = openSheet({
    title: 'Reverse this entry?',
    body: h`<form id="rv" novalidate class="stack"><p class="muted">The money is taken out of (or put back into) the cash book again. The entry stays in the list marked as reversed.</p>
      <div class="field"><label for="rv-r">Reason</label><input id="rv-r" name="reason" type="text" maxlength="300" placeholder="e.g. Entered twice"></div></form>`,
    footer: h`<button class="btn secondary" data-sheet-close>Cancel</button><button class="btn danger" id="rv-go">Reverse</button>`,
  });
  const form = sheet.el.querySelector('#rv');
  sheet.el.querySelector('#rv-go').addEventListener('click', async (e) => {
    clearErrors(form); busy(e.target, true);
    try { await post(`/api/deposit-payments/${paymentId}/reverse`, readForm(form)); sheet.close(); toast('Reversed'); done(); }
    catch (err) { busy(e.target, false); if (err instanceof ApiError && err.fields && showErrors(form, err.fields)) return; toast(err.message, 'error'); }
  });
}

function addDeposit(p) {
  const sheet = openSheet({
    title: `Deposit: ${p.party_name}`,
    body: h`<form id="ad" class="form-grid" novalidate>
      <div class="field"><label for="ad-a">Amount</label><div class="input-affix"><span>₹</span><input id="ad-a" name="amount" type="number" inputmode="decimal" min="1" step="0.01" value="${p.installment_amount}"></div></div>
      <div class="field"><label for="ad-d">Date</label><input id="ad-d" name="paid_on" type="date" value="${todayLocal()}" min="${p.start_date}" max="${todayLocal()}"></div>
      <div class="field"><label for="ad-m">Received by</label>${modeSelect('ad-m')}</div>
      <div class="field"><label for="ad-n">Note</label><input id="ad-n" name="note" type="text" maxlength="300"></div></form>`,
    footer: h`<button class="btn secondary" data-sheet-close>Cancel</button><button class="btn good" id="ad-go">Save deposit</button>`,
  });
  const form = sheet.el.querySelector('#ad');
  sheet.el.querySelector('#ad-go').addEventListener('click', async (e) => {
    const f = readForm(form); clearErrors(form); busy(e.target, true);
    try { await post(`/api/deposits/${p.id}/payments`, { amount: numOrNull(f.amount), paid_on: f.paid_on, pay_mode: f.pay_mode, note: strOrNull(f.note) }); sheet.close(); toast('Deposit saved'); state.rerender(); }
    catch (err) { busy(e.target, false); if (err instanceof ApiError && err.fields && showErrors(form, err.fields)) return; toast(err.message, 'error'); }
  });
}

function payOut(p) {
  const sheet = openSheet({
    title: `Pay out: ${p.party_name}`,
    body: h`<form id="po" class="form-grid" novalidate>
      <div class="field"><label for="po-d">Pay-out date</label><input id="po-d" name="date" type="date" value="${todayLocal()}" min="${p.start_date}" max="${todayLocal()}"></div>
      <div class="field"><label for="po-m">Paid by</label>${modeSelect('po-m')}</div>
      <div class="full"><div class="notice info" id="po-q" aria-live="polite">Working it out…</div></div></form>`,
    footer: h`<button class="btn secondary" data-sheet-close>Cancel</button><button class="btn good" id="po-go">Pay out and close plan</button>`,
  });
  const form = sheet.el.querySelector('#po');
  const box = sheet.el.querySelector('#po-q');
  let allowLocked = false;
  const refresh = async () => {
    const date = form.querySelector('[name="date"]').value;
    if (!date) return;
    try {
      const q = await get(`/api/deposits/${p.id}/quote?date=${date}`);
      const why = { locked: `Inside the lock-in (until ${fmtDate(q.lock_in_ends)}). Early-exit rate ${q.rate_used}% p.a. applies.`, early: `After lock-in, before maturity. Early-exit rate ${q.rate_used}% p.a. applies.`, matured: `Matured. Full rate ${q.rate_used}% p.a. applies.` }[q.phase];
      box.className = q.phase === 'locked' ? 'notice' : 'notice good';
      box.textContent = `${why} Deposited ${inr(q.principal)} + interest ${inr(q.interest)} = pay ${inr(q.payable)}.`;
    } catch (err) { box.className = 'notice bad'; box.textContent = err.message; }
  };
  form.addEventListener('change', refresh);
  refresh();
  sheet.el.querySelector('#po-go').addEventListener('click', async (e) => {
    const f = readForm(form); clearErrors(form);
    const send = async (extra = {}) => post(`/api/deposits/${p.id}/withdraw`, { date: f.date, pay_mode: f.pay_mode, ...extra });
    busy(e.target, true);
    try {
      try { await send(); }
      catch (err) {
        if (err.data && err.data.code === 'LOCKED') {
          if (!(await confirmSheet({ title: 'Pay out inside the lock-in?', message: `${err.message}`, confirmLabel: 'Pay out early' }))) { busy(e.target, false); return; }
          allowLocked = true; await send({ allow_locked: true });
        } else if (err.data && err.data.code === 'LOW_CASH') {
          if (!(await confirmSheet({ title: 'Not enough cash', message: err.message, confirmLabel: 'Continue anyway' }))) { busy(e.target, false); return; }
          await send({ allow_locked: allowLocked, allow_low_cash: true });
        } else throw err;
      }
      sheet.close(); toast('Paid out. Plan closed.'); state.rerender();
    } catch (err) { busy(e.target, false); if (err instanceof ApiError && err.fields && showErrors(form, err.fields)) return; toast(err.message, 'error'); }
  });
}
