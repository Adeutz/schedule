// Alex's line award (the Navtech line calendar PDF, "January 2027 MSP CA"):
// read on his phone, and only his own line kept — the PDF has every pilot's
// name, and none of that leaves the phone. The reading is his LIP Trip
// Calendar's (parseLineCalendar), so both see the award the same way.
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_NAMES = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/;
const CLOCK = /^\d{2}:\d{2}$/;
const CREDIT = /^\d{3}:\d{2}$/;
const MONTH_DAY = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\d{1,2}$/;

let loading = null;
function pdfjs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  loading = loading || new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${PDFJS}pdf.min.js`;
    script.onload = () => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.js`;
      resolve(window.pdfjsLib);
    };
    script.onerror = () => {
      loading = null;
      reject(new Error("couldn't load the PDF reader (no connection?)"));
    };
    document.head.append(script);
  });
  return loading;
}

// Positioned text of each page, as seen (rotated pages turned upright)
async function extractPages(pdf) {
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const m = vp.transform;
    const items = [];
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue;
      const s = it.str.replace(/\s+/g, ' ').trim();
      if (!s) continue;
      const e = it.transform[4], f = it.transform[5];
      items.push({ s, x: m[0] * e + m[2] * f + m[4], y: m[1] * e + m[3] * f + m[5] });
    }
    pages.push({ n: p, width: vp.width, height: vp.height, items });
    if (page.cleanup) page.cleanup();
  }
  return pages;
}

// The LIP Trip Calendar's reader: one row per pilot, with its trips
// ({id, startDay, endDay, report, release, credit, carryIn, carryOut, labels})
// and other duties ({code, day, start, end}). Day 0 is C/IN, 99 C/Out.
export function parseLineCalendar(pages) {
  const rows = [];
  let title = '';
  for (const pg of pages) {
    const its = pg.items;
    if (!title) {
      const t = its.find(i => /^Period:/i.test(i.s));
      if (t) title = its.filter(i => Math.abs(i.y - t.y) < 2).sort((a, b) => a.x - b.x).map(i => i.s).join(' ');
    }
    const names = its.filter(i => DAY_NAMES.test(i.s));
    if (!names.length) continue;
    const topY = Math.min(...names.map(i => i.y));
    const cols = [];
    for (const n of names.filter(i => Math.abs(i.y - topY) < 1)) {
      const num = its.find(i => /^\d{1,2}$/.test(i.s) && Math.abs(i.x - n.x) < 3 && i.y > n.y && i.y - n.y < 10);
      if (num) cols.push({ x: n.x, day: +num.s });
    }
    // They run across the bid month, which isn't quite the calendar's:
    // February's are 31, 1, 2 … 28, 1. Each one's calendar month, from the
    // award's: -1 before it, 0 its own, 1 after
    cols.sort((a, b) => a.x - b.x);
    cols.forEach((c, i) => {
      const last = cols[i - 1];
      c.off = last ? last.off + (c.day < last.day ? 1 : 0) : cols[1] && c.day > cols[1].day ? -1 : 0;
    });
    const cin = its.find(i => i.s === 'C/IN' && Math.abs(i.y - topY) < 1);
    const cout = its.find(i => i.s === 'C/Out' && Math.abs(i.y - topY) < 1);
    if (cin) cols.push({ x: cin.x, day: 0, off: -1 });
    if (cout) cols.push({ x: cout.x, day: 99, off: 1 });
    cols.sort((a, b) => a.x - b.x);
    const colAt = x => {
      let best = null;
      for (const c of cols) if (!best || Math.abs(c.x - (x + 1)) < Math.abs(best.x - (x + 1))) best = c;
      return best || { day: null };
    };
    const dayAt = x => colAt(x).day;
    const bottomY = Math.max(...names.map(i => i.y));
    const gridBottom = bottomY > topY + 50 ? bottomY - 2 : pg.height;

    const labels = its.filter(i => /^\d+\s*\/\s*\d+$/.test(i.s) || /^Open-\d+$/i.test(i.s)).sort((a, b) => a.y - b.y);
    labels.forEach((lab, li) => {
      const top = lab.y - 5.5;
      const bottom = li + 1 < labels.length ? labels[li + 1].y - 5.5 : gridBottom;
      const inRow = its.filter(i => i.y >= top && i.y < bottom && i.x > lab.x + 30);
      const m = /^(\d+)\s*\/\s*(\d+)$/.exec(lab.s);
      // The line value printed under the label ('Cr:082:18'): the month's PPE
      // threshold (Alex, Dec 16). Only that is read from those lines
      const info = its.filter(i => Math.abs(i.x - lab.x) < 2 && i.y > lab.y && i.y < bottom).map(i => i.s).join(' ');
      const value = /Cr:\s*(\d{2,3}:\d{2})/.exec(info);
      const row = { label: lab.s, emp: m ? m[2] : null, credit: value ? value[1] : null, trips: [], activities: [] };
      for (const idIt of inRow) {
        if (!/^[A-Z0-9]{3,6}$/.test(idIt.s)) continue;
        const pos = inRow.find(i => /^(CA|FO|FA)$/.test(i.s) && Math.abs(i.y - idIt.y - 6) < 1.5 && Math.abs(i.x - idIt.x) < 4);
        if (!pos) continue;
        const at = (dy, re) => inRow.find(i => Math.abs(i.y - (idIt.y + dy)) < 1.5 && Math.abs(i.x - idIt.x) < 4 && re.test(i.s));
        const rpt = at(-18, CLOCK);
        const cr = at(-6, CREDIT);
        const cinDate = at(-12, MONTH_DAY);
        const relLine = inRow.filter(i => Math.abs(i.y - (idIt.y - 12)) < 1.5 && i.x >= idIt.x - 2 && CLOCK.test(i.s)).sort((a, b) => a.x - b.x);
        const rel = relLine[0] || null;
        const startDay = dayAt(idIt.x);
        const endDay = rel ? dayAt(rel.x) : startDay;
        const coutDate = inRow.find(i => Math.abs(i.y - (idIt.y - 18)) < 1.5 && MONTH_DAY.test(i.s) && rel && Math.abs(i.x - rel.x) < 4);
        const labelsLine = inRow.filter(i => Math.abs(i.y - (idIt.y - 24)) < 1.5 && /^[A-Z]{3}$/.test(i.s) && i.x >= idIt.x - 3 && (!rel || i.x <= rel.x + 3)).sort((a, b) => a.x - b.x);
        row.trips.push({
          id: idIt.s, startDay, endDay,
          report: rpt ? rpt.s : null, release: rel ? rel.s : null, credit: cr ? cr.s : null,
          carryIn: cinDate ? cinDate.s : null, carryOut: coutDate ? coutDate.s : null,
          labels: labelsLine.map(i => i.s),
          off: [colAt(idIt.x).off || 0, colAt(rel ? rel.x : idIt.x).off || 0],
        });
      }
      row.trips.sort((a, b) => a.off[0] - b.off[0] || a.startDay - b.startDay);
      for (const it of inRow) {
        if (!/^[A-Z0-9]{2,5}$/.test(it.s)) continue;
        if (row.trips.some(t => t.id === it.s && dayAt(it.x) === t.startDay)) continue;
        if (inRow.some(i => /^(CA|FO|FA)$/.test(i.s) && Math.abs(i.y - it.y - 6) < 1.5 && Math.abs(i.x - it.x) < 4)) continue;
        const st = inRow.find(i => Math.abs(i.y - (it.y - 18)) < 1.5 && Math.abs(i.x - it.x) < 4 && CLOCK.test(i.s));
        const en = inRow.find(i => Math.abs(i.y - (it.y - 12)) < 1.5 && Math.abs(i.x - it.x) < 4 && CLOCK.test(i.s));
        const day = dayAt(it.x);
        if (!st || !en || !day || day > 31) continue;
        row.activities.push({ code: it.s, day, start: st.s, end: en.s, off: colAt(it.x).off || 0 });
      }
      row.activities.sort((a, b) => a.off - b.off || a.day - b.day);
      rows.push(row);
    });
  }
  return { title, rows };
}

const pad = n => String(n).padStart(2, '0');

// His row as the notifier keeps it: {month: '2027-01', credit: '082:18' (the
// line value), trips: [{id, start,
// report, end, release, credit, places}], other: [{code, date, start, end}]}
// — dates of the day columns, carried-in / carried-out trips by their dates
export function lineFrom(title, row) {
  const period = /Period:\s*([A-Z][a-z]{2})[_ ]?(\d{4})/.exec(title || '');
  if (!period) throw new Error("this doesn't look like a line award (no Period: on it)");
  const month0 = MONTHS.indexOf(period[1]);
  const year = Number(period[2]);
  const iso = (y, m0, d) => {
    const date = new Date(Date.UTC(y, m0, d));
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
  };
  const byName = text => {               // 'Dec30' / 'Feb02', next to this month
    const m0 = MONTHS.indexOf(text.slice(0, 3));
    let y = year;
    if (m0 - month0 > 6) y -= 1;
    if (month0 - m0 > 6) y += 1;
    return iso(y, m0, Number(text.slice(3)));
  };
  const trips = [];
  for (const t of row.trips) {
    if (!t.report || !t.release) continue;
    const start = t.startDay === 0 ? (t.carryIn && byName(t.carryIn)) : iso(year, month0 + t.off[0], t.startDay);
    const end = t.endDay === 99 ? (t.carryOut && byName(t.carryOut)) : iso(year, month0 + t.off[1], t.endDay);
    if (!start || !end) continue;
    trips.push({ id: t.id, start, report: t.report, end, release: t.release, credit: t.credit || '', places: t.labels });
  }
  const other = row.activities.map(a => ({ code: a.code, date: iso(year, month0 + a.off, a.day), start: a.start, end: a.end }));
  return { month: `${year}-${pad(month0 + 1)}`, credit: row.credit || '', trips, other };
}

// The award PDF (a File) -> {line: his line for the notifier, lip: what his
// LIP Trip Calendar takes when he pastes it (his row as it reads the PDF, no
// names)}, found by his employee number; null when it isn't in the PDF
export async function readAward(file, employee) {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const { title, rows } = parseLineCalendar(await extractPages(pdf));
  if (!rows.length) throw new Error("this doesn't look like a line award (no pilots' lines in it)");
  const row = rows.find(r => r.emp === String(employee).trim());
  if (!row) return null;
  const line = lineFrom(title, row);
  // For LIP: his row and the open lines ('Open-12', no names), never anyone else's
  // (as LIP reads the PDF itself: without the columns' months)
  const plain = r => ({ ...r, trips: r.trips.map(({ off, ...t }) => t), activities: r.activities.map(({ off, ...a }) => a) });
  const open = rows.filter(r => !r.emp && /^Open-\d+$/i.test(r.label)).map(plain);
  return { line, lip: { lipLine: 1, month: line.month, title, row: plain(row), open } };
}
