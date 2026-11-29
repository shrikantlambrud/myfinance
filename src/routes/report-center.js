'use strict';
// Report Centre API: list the reports, run one, download it as Excel. (The PDF is made by the print page.)
const { check } = require('../lib/validate');
const { ownerOnly } = require('../lib/guards');
const { badRequest, notFound } = require('../lib/errors');
const { range } = require('../services/report-data');
const { catalog, runReport, REPORTS } = require('../services/report-catalog');
const { buildXlsx } = require('../lib/xlsx');

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

module.exports = (router, { db }) => {
  async function build(ctx) {
    const q = check(ctx.query, {
      id: { t: 'str', req: true, max: 40, label: 'Report' },
      from: { t: 'date', def: null }, to: { t: 'date', def: null }, party_id: { t: 'int', min: 1, def: null },
    });
    const def = REPORTS.find((r) => r.id === q.id);
    if (!def) throw notFound('Unknown report');
    const { from, to } = range(q, ctx.today());
    if (def.params === 'range' && from > to) throw badRequest('The start date is after the end date', { fields: { from: 'The start date is after the end date' } });
    if (def.params === 'party' && !q.party_id) throw badRequest('Choose a customer', { fields: { party_id: 'Choose a customer' } });
    const doc = await runReport(db, q.id, { from, to, party_id: q.party_id }, ctx.today());
    if (!doc) throw notFound('Customer not found');
    return { doc, from, to, def };
  }

  router.get('/api/report-center/catalog', ...ownerOnly, async () => ({ reports: catalog() }));

  router.get('/api/report-center/run', ...ownerOnly, async (ctx) => (await build(ctx)).doc);

  router.get('/api/report-center/export.xlsx', ...ownerOnly, async (ctx) => {
    const { doc, from, to, def } = await build(ctx);
    const stamp = def.params === 'range' ? `${from}_to_${to}` : def.params === 'asof' ? to : def.params === 'party' ? `customer_${ctx.query.party_id}_${ctx.today()}` : ctx.today();
    return {
      __res: true, status: 200, raw: buildXlsx(doc),
      headers: { 'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="${def.id}_${stamp}.xlsx"`, 'Cache-Control': 'no-store' },
    };
  });
};
