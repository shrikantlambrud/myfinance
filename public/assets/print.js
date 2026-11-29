// Print / "Save as PDF" page for the Report Centre. Reads the same report document the screen and Excel use.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (iso) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : '');
const rupees = (n) => {
  const v = Number(n) || 0;
  const s = Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '−' : '') + '₹' + s;
};

function cellText(col, v) {
  if (v === null || v === undefined || v === '') return '';
  if (col.type === 'money') return rupees(v);
  if (col.type === 'date') return fmtDate(v);
  if (col.type === 'percent') return `${Number(v).toFixed(1)}%`;
  if (col.type === 'int') return Number(v).toLocaleString('en-IN');
  return String(v);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function render(doc) {
  const sheet = document.getElementById('sheet');
  sheet.textContent = '';
  document.title = `${doc.title} - ${doc.business || ''}`.trim();
  sheet.append(el('div', 'biz', doc.business || ''), el('h1', '', doc.title), el('div', 'sub', doc.subtitle || ''), el('div', 'gen', `Generated on ${fmtDate(doc.generated_on)}`));
  if (!doc.rows.length) { sheet.append(el('p', 'empty', 'Nothing to show for this selection.')); }
  const table = el('table');
  const head = el('tr');
  doc.columns.forEach((c) => head.append(el('th', c.type === 'text' ? '' : 'r', c.label)));
  const thead = el('thead'); thead.append(head); table.append(thead);
  const tbody = el('tbody');
  for (const row of doc.rows) {
    const tr = el('tr', row._style || '');
    doc.columns.forEach((c, i) => {
      const td = el('td', c.type === 'text' ? '' : 'r', cellText(c, row[c.key]));
      if (c.type === 'money' && Number(row[c.key]) < 0) td.classList.add('neg');
      if (row._style === 'head' && i === 0) td.colSpan = doc.columns.length;
      if (!(row._style === 'head' && i > 0)) tr.append(td);
    });
    tbody.append(tr);
  }
  if (doc.totals) {
    const tr = el('tr', 'totals');
    doc.columns.forEach((c, i) => tr.append(el('td', c.type === 'text' ? '' : 'r', cellText(c, doc.totals[c.key] === undefined && i === 0 ? 'Total' : doc.totals[c.key]))));
    tbody.append(tr);
  }
  table.append(tbody);
  sheet.append(table);
  // wide tables print sideways
  const css = document.styleSheets[0];
  try { css.insertRule(`@page { size: A4 ${doc.columns.length > 6 ? 'landscape' : 'portrait'}; margin: 12mm; }`, css.cssRules.length); } catch { /* ignore */ }
}

async function main() {
  const q = new URLSearchParams(location.search);
  const token = (() => { try { return localStorage.getItem('mf_token'); } catch { return null; } })();
  const sheet = document.getElementById('sheet');
  document.getElementById('print').addEventListener('click', () => window.print());
  document.getElementById('close').addEventListener('click', () => { window.close(); if (!window.closed) history.back(); });
  if (!token) { sheet.textContent = ''; sheet.append(el('p', 'error', 'Please sign in to the app first, then open this report again.')); return; }
  const params = new URLSearchParams();
  ['id', 'from', 'to', 'party_id'].forEach((k) => { if (q.get(k)) params.set(k, q.get(k)); });
  let res;
  try { res = await fetch('/api/report-center/run?' + params, { headers: { Authorization: 'Bearer ' + token } }); }
  catch { sheet.textContent = ''; sheet.append(el('p', 'error', 'Cannot reach the server. Check your internet connection.')); return; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { sheet.textContent = ''; sheet.append(el('p', 'error', data.error || 'Could not load the report.')); return; }
  render(data);
  if (q.get('autoprint') === '1') setTimeout(() => window.print(), 350);
}
main();
