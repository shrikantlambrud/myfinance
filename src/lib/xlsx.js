'use strict';
// Minimal .xlsx writer (no dependencies): one sheet, real numbers and dates, rupee formatting,
// bold header and totals, frozen header row. Input is a Report Centre document.

/* ---------- tiny zip (store, no compression) ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function zip(files) {
  const now = new Date();
  const dosTime = (now.getUTCHours() << 11) | (now.getUTCMinutes() << 5) | (now.getUTCSeconds() >> 1);
  const dosDate = ((now.getUTCFullYear() - 1980) << 9) | ((now.getUTCMonth() + 1) << 5) | now.getUTCDate();
  const locals = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const data = f.data;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/* ---------- xlsx pieces ---------- */
const esc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const serial = (iso) => Math.round((Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000);

const TYPES = ['text', 'int', 'money', 'date', 'percent'];
const STYLES = ['normal', 'total', 'muted', 'head'];
const NUMFMT = { int: 3, money: 164, date: 165, percent: 166 };

// cellXfs layout: 0 default, 1 title, 2 subtitle, 3 header-left, 4 header-right, then one per (style, type)
function buildStyles() {
  const xfs = [];
  const xf = (o) => `<xf numFmtId="${o.num || 0}" fontId="${o.font || 0}" fillId="${o.fill || 0}" borderId="${o.border || 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"${o.align ? ' applyAlignment="1"' : ''}>${o.align ? `<alignment ${o.align}/>` : ''}</xf>`;
  xfs.push(xf({}), xf({ font: 2 }), xf({ font: 4 }));
  xfs.push(xf({ font: 1, fill: 2, border: 2, align: 'horizontal="left" vertical="center" wrapText="1"' }));
  xfs.push(xf({ font: 1, fill: 2, border: 2, align: 'horizontal="right" vertical="center" wrapText="1"' }));
  for (const st of STYLES) {
    for (const t of TYPES) {
      const o = { num: NUMFMT[t] || 0 };
      if (st === 'total') { o.font = 1; o.border = 1; }
      if (st === 'muted') o.font = 3;
      if (st === 'head') { o.font = 1; o.fill = 3; }
      o.align = t === 'text' ? 'horizontal="left" vertical="center"' : 'horizontal="right" vertical="center"';
      xfs.push(xf(o));
    }
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="3"><numFmt numFmtId="164" formatCode="&quot;₹&quot;#,##0.00;[Red]\\-&quot;₹&quot;#,##0.00"/><numFmt numFmtId="165" formatCode="dd\\-mmm\\-yyyy"/><numFmt numFmtId="166" formatCode="0.0&quot;%&quot;"/></numFmts>
<fonts count="5"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><name val="Calibri"/></font><font><i/><sz val="11"/><color rgb="FF6B7280"/><name val="Calibri"/></font><font><sz val="11"/><color rgb="FF4B5563"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFD9E2F3"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFEEF2F7"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color rgb="FF374151"/></top><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FF374151"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}
const xfIndex = (style, type) => 5 + STYLES.indexOf(style) * TYPES.length + TYPES.indexOf(type);

function cellXml(ref, value, type, style) {
  const s = xfIndex(style, type);
  if (value === null || value === undefined || value === '') return `<c r="${ref}" s="${s}"/>`;
  if (type === 'date') return `<c r="${ref}" s="${s}"><v>${serial(value)}</v></c>`;
  if (type === 'int' || type === 'money' || type === 'percent') {
    const n = Number(value);
    return Number.isFinite(n) ? `<c r="${ref}" s="${s}"><v>${n}</v></c>` : `<c r="${ref}" s="${s}"/>`;
  }
  return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`;
}

function sheetXml(doc) {
  const cols = doc.columns;
  const rowsXml = [];
  let r = 1;
  const textRow = (text, s) => { rowsXml.push(`<row r="${r}"><c r="A${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c></row>`); r++; };
  textRow(`${doc.business || ''} - ${doc.title}`, 1);
  textRow(doc.subtitle || '', 2);
  textRow(`Generated on ${doc.generated_on}`, 2);
  rowsXml.push(`<row r="${r}"/>`); r++;
  const headerRow = r;
  rowsXml.push(`<row r="${r}" ht="30" customHeight="1">${cols.map((c, i) => `<c r="${colName(i)}${r}" s="${c.type === 'text' ? 3 : 4}" t="inlineStr"><is><t xml:space="preserve">${esc(c.label)}</t></is></c>`).join('')}</row>`);
  r++;
  const widths = cols.map((c) => Math.min(24, Math.max(9, String(c.label).length + 3)));
  const bump = (i, c, v) => {
    let len = 0;
    if (c.type === 'money') len = Number(v).toFixed(2).length + 4;
    else if (c.type === 'date') len = 13;
    else if (c.type === 'percent') len = 7;
    else len = String(v === null || v === undefined ? '' : v).length;
    widths[i] = Math.min(46, Math.max(widths[i], len + 2));
  };
  for (const row of doc.rows) {
    const style = row._style || 'normal';
    const cells = cols.map((c, i) => {
      const v = row[c.key];
      if (v !== null && v !== undefined) bump(i, c, v);
      return cellXml(`${colName(i)}${r}`, v, c.type, style);
    });
    rowsXml.push(`<row r="${r}">${cells.join('')}</row>`);
    r++;
  }
  if (doc.totals) {
    const cells = cols.map((c, i) => {
      const v = doc.totals[c.key];
      if (v !== null && v !== undefined) bump(i, c, v);
      return cellXml(`${colName(i)}${r}`, v === undefined && i === 0 ? 'Total' : v, v === undefined && i === 0 ? 'text' : c.type, 'total');
    });
    rowsXml.push(`<row r="${r}">${cells.join('')}</row>`);
    r++;
  }
  const colsXml = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`;
  const landscape = cols.length > 6 ? 'landscape' : 'portrait';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>${colsXml}<sheetData>${rowsXml.join('')}</sheetData>
<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${landscape}" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

function buildXlsx(doc) {
  const sheetName = String(doc.title).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31) || 'Report';
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: buildStyles() },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml(doc) },
  ].map((f) => ({ name: f.name, data: Buffer.from(f.data, 'utf8') }));
  return zip(files);
}

module.exports = { buildXlsx, crc32, zip };
