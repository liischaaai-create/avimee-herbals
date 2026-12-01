// Checks every address in an Excel/CSV file and writes a results Excel next to it.
// Read-only lookups: no orders, messages or couriers are touched.
// Usage: node check-excel.js "My RTO addresses.xlsx"
require('dotenv').config({ path: __dirname + '/.env' });
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const { checkAddress } = require('./lib/address');

const MAX_ROWS = Number(process.env.MAX_ROWS || 300);

const RESULT = {
  READY:          ['Ready to ship',       'FFDCFCE7'],
  FIXED:          ['Fixed by Google',     'FFDBEAFE'],
  ASK_CUSTOMER:   ['Ask customer',        'FFFEF9C3'],
  CHECK_MANUALLY: ['Person should check', 'FFFEE2E2'],
  ERROR:          ['Error',               'FFE5E7EB'],
};

// Shopify exports state codes (GJ, MH…); Google understands full names better.
const STATE_CODES = {
  AN: 'Andaman and Nicobar Islands', AP: 'Andhra Pradesh', AR: 'Arunachal Pradesh', AS: 'Assam', BR: 'Bihar',
  CH: 'Chandigarh', CT: 'Chhattisgarh', CG: 'Chhattisgarh', DN: 'Dadra and Nagar Haveli and Daman and Diu',
  DD: 'Dadra and Nagar Haveli and Daman and Diu', DL: 'Delhi', GA: 'Goa', GJ: 'Gujarat', HR: 'Haryana',
  HP: 'Himachal Pradesh', JK: 'Jammu and Kashmir', JH: 'Jharkhand', KA: 'Karnataka', KL: 'Kerala', LA: 'Ladakh',
  LD: 'Lakshadweep', MP: 'Madhya Pradesh', MH: 'Maharashtra', MN: 'Manipur', ML: 'Meghalaya', MZ: 'Mizoram',
  NL: 'Nagaland', OR: 'Odisha', OD: 'Odisha', PY: 'Puducherry', PB: 'Punjab', RJ: 'Rajasthan', SK: 'Sikkim',
  TN: 'Tamil Nadu', TS: 'Telangana', TG: 'Telangana', TR: 'Tripura', UP: 'Uttar Pradesh', UT: 'Uttarakhand',
  UK: 'Uttarakhand', WB: 'West Bengal',
};

// Works with our template and with a Shopify orders export (prefers "Shipping …" columns).
function mapColumns(headerRow) {
  const headers = [];
  headerRow.eachCell((cell, col) => headers.push({ col, text: String(cell.text || '').trim() }));
  const pick = (re, exclude) => {
    let found = headers.filter(h => re.test(h.text) && !(exclude && exclude.test(h.text)));
    if (found.some(h => /shipping/i.test(h.text))) found = found.filter(h => /shipping/i.test(h.text));
    return found.map(h => h.col);
  };
  const correct = pick(/correct|actual/i);
  const what = pick(/happen|reason|remark/i);
  let address = pick(/address/i, /correct|actual|email|happen|reason/i);
  if (!address.length) address = pick(/street/i);
  return {
    order: pick(/order|^name$/i)[0],
    address,
    city: pick(/city|town/i)[0],
    state: pick(/state|province/i, /statement/i)[0],
    pin: pick(/\bpin\b|pincode|postal|zip/i)[0],
    what: what[0],
    correct: correct[0],
  };
}

const text = (row, col) => (col ? String(row.getCell(col).text || '').trim() : '');

async function readInput(file) {
  const wb = new ExcelJS.Workbook();
  if (/\.csv$/i.test(file)) await wb.csv.readFile(file);
  else await wb.xlsx.readFile(file);
  const ws = wb.getWorksheet('Addresses') || wb.worksheets[0];
  const cols = mapColumns(ws.getRow(1));
  if (!cols.address.length) throw new Error('Could not find an "Address" column in the first row.');

  const rows = [];
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const order = text(row, cols.order);
    if (/^example/i.test(order)) return;
    const address = cols.address.map(c => text(row, c)).filter(Boolean).join('\n');
    if (!address) return;
    let state = text(row, cols.state);
    if (STATE_CODES[state.toUpperCase()]) state = STATE_CODES[state.toUpperCase()];
    rows.push({
      order, address, city: text(row, cols.city), state,
      pin: text(row, cols.pin).replace(/[^0-9]/g, ''),
      what: text(row, cols.what), correct: text(row, cols.correct),
    });
  });
  return rows;
}

async function checkAll(rows) {
  const out = new Array(rows.length);
  let next = 0, done = 0;
  async function worker() {
    while (next < rows.length) {
      const i = next++;
      const r = rows[i];
      try {
        const lines = r.address.split(/\n/).map(l => l.trim()).filter(Boolean);
        out[i] = await checkAddress({ lines, city: r.city, state: r.state, pin: r.pin });
      } catch (err) {
        out[i] = { verdict: 'ERROR', error: err.message };
      }
      done++;
      process.stdout.write(`\r  Checked ${done} of ${rows.length}`);
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  process.stdout.write('\n');
  return out;
}

const LANDMARK_BASIS = {
  building: '',
  area: ' — area only, confirm with customer',
  pin: ' — middle of PIN area, not the house; ask customer',
};
function landmarkText(l) {
  if (!l) return '';
  if (l.error) return l.error;
  if (!l.list.length) return 'No well-known place nearby';
  const [first, ...rest] = l.list;
  return `Near ${first.name} (${first.metres} m)${LANDMARK_BASIS[l.basis] || ''}`
    + (rest.length ? `\nAlso: ${rest.slice(0, 2).map(p => `${p.name} (${p.metres} m)`).join(', ')}` : '');
}

function styleHeader(row, color) {
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.height = 32;
  row.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } }; });
}

async function writeResults(file, rows, results) {
  const wb = new ExcelJS.Workbook();
  wb.calcProperties.fullCalcOnLoad = true;
  const ws = wb.addWorksheet('Results', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  ws.columns = [
    { header: 'Order ID', width: 14 },
    { header: 'Customer address (as typed)', width: 40 },
    { header: 'City', width: 14 },
    { header: 'State', width: 14 },
    { header: 'PIN code', width: 10 },
    { header: 'What happened', width: 24 },
    { header: 'Correct address (yours)', width: 34 },
    { header: 'RESULT', width: 20 },
    { header: 'Address for courier (after Google)', width: 48 },
    { header: 'What Google changed', width: 40 },
    { header: 'Missing — ask customer', width: 26 },
    { header: 'Problems found', width: 40 },
    { header: 'How sure is Google', width: 12 },
    { header: 'Map', width: 10 },
    { header: 'Nearest landmark', width: 34 },
    { header: 'Was Google right? (Yes / No / Partly)', width: 18 },
    { header: 'Your notes', width: 30 },
  ];
  styleHeader(ws.getRow(1), 'FF1F4E79');
  ['P1', 'Q1'].forEach(a => { ws.getCell(a).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7C3AED' } }; });

  rows.forEach((r, i) => {
    const d = results[i];
    const [label, fill] = RESULT[d.verdict] || RESULT.ERROR;
    const list = d.checklist || [];
    const row = ws.addRow([
      r.order, r.address, r.city, r.state, r.pin, r.what, r.correct,
      label,
      d.correctedAddress || '',
      (d.changes || []).join('\n'),
      list.filter(x => x.required && x.status === 'missing').map(x => x.label).join('\n'),
      d.error ? d.error : list.filter(x => x.status === 'problem').map(x => x.note).join('\n'),
      d.confidence || '',
      d.map ? { text: 'Open map', hyperlink: `https://www.google.com/maps?q=${d.map.lat},${d.map.lng}` } : '',
      landmarkText(d.landmarks),
      '', '',
    ]);
    row.alignment = { vertical: 'top', wrapText: true };
    row.getCell(8).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } };
    row.getCell(8).font = { bold: true };
    if (d.map) row.getCell(14).font = { color: { argb: 'FF2563EB' }, underline: true };
    row.getCell(16).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No,Partly"'] };
    row.getCell(16).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F3FF' } };
  });
  ws.autoFilter = { from: 'A1', to: 'Q1' };

  // Summary — counts update automatically as you fill in "Was Google right?".
  const s = wb.addWorksheet('Summary');
  s.columns = [{ width: 46 }, { width: 14 }, { width: 60 }];
  const n = rows.length;
  const count = v => results.filter(r => r.verdict === v).length;
  const line = (label, formula, result, note = '', bold = false) => {
    const row = s.addRow([label, { formula, result }, note]);
    if (bold) row.font = { bold: true };
    return row;
  };
  styleHeader(s.addRow(['What we measured', 'Count', 'What it means']), 'FF1F4E79');
  line('Addresses checked', `COUNTA(Results!B2:B${n + 1})`, n);
  line('Ready to ship', 'COUNTIF(Results!H:H,"Ready to ship")', count('READY'), 'Nothing missing. Send as it is.');
  line('Fixed by Google', 'COUNTIF(Results!H:H,"Fixed by Google")', count('FIXED'), 'Google filled in or corrected details.');
  line('Ask customer', 'COUNTIF(Results!H:H,"Ask customer")', count('ASK_CUSTOMER'), 'Something only the customer knows is missing (usually flat number).');
  line('Person should check', 'COUNTIF(Results!H:H,"Person should check")', count('CHECK_MANUALLY'), 'Conflicting details, e.g. wrong PIN code.');
  line('Errors', 'COUNTIF(Results!H:H,"Error")', count('ERROR'), 'Could not be checked (see "Problems found").');
  const auto = count('READY') + count('FIXED');
  line('Can ship without asking the customer', `IFERROR((B3+B4)/B2,0)`, n ? auto / n : 0, 'Ready + Fixed by Google, as a share of all addresses.', true).getCell(2).numFmt = '0%';
  s.addRow([]);
  styleHeader(s.addRow(['Your review (fill column P on the Results sheet)', 'Count', '']), 'FF7C3AED');
  line('Google was right', 'COUNTIF(Results!P:P,"Yes")', 0);
  line('Google was partly right', 'COUNTIF(Results!P:P,"Partly")', 0);
  line('Google was wrong', 'COUNTIF(Results!P:P,"No")', 0);
  line('Google accuracy', 'IFERROR((B11+0.5*B12)/(B11+B12+B13),"-")', '-', 'Partly right counts as half.', true).getCell(2).numFmt = '0%';

  // Never overwrite an earlier results file: it may hold the reviewer's Yes/No answers.
  const base = path.join(path.dirname(file), path.basename(file, path.extname(file)) + ' - RESULTS');
  let outFile = `${base}.xlsx`;
  for (let i = 2; fs.existsSync(outFile); i++) outFile = `${base} (${i}).xlsx`;
  try {
    await wb.xlsx.writeFile(outFile);
  } catch (err) {
    if (err.code === 'EBUSY') throw new Error(`Close "${path.basename(outFile)}" in Excel, then run again.`);
    throw err;
  }
  return outFile;
}

(async () => {
  const file = process.argv[2];
  if (!file) {
    console.log('Usage: node check-excel.js "My RTO addresses.xlsx"');
    process.exit(1);
  }
  try {
    const rows = await readInput(path.resolve(file));
    if (!rows.length) throw new Error('No addresses found. Fill in the "Customer address" column (rows marked EXAMPLE are skipped).');
    if (rows.length > MAX_ROWS) throw new Error(`File has ${rows.length} addresses; the limit is ${MAX_ROWS} per run to keep Google costs small. Split the file, or set MAX_ROWS in .env.`);
    console.log(`\n  Found ${rows.length} addresses. Checking with Google and India Post…`);
    const results = await checkAll(rows);
    const outFile = await writeResults(path.resolve(file), rows, results);
    const tally = Object.keys(RESULT).map(k => `${RESULT[k][0]}: ${results.filter(r => r.verdict === k).length}`).join(' | ');
    console.log(`  ${tally}\n  Results saved to: ${outFile}\n`);
  } catch (err) {
    console.error(`\n  ${err.message}\n`);
    process.exit(1);
  }
})();
