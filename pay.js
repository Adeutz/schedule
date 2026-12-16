// Pay, worked out on the page from two files — apart from it, so it can be
// checked on its own:
//   pay.json          the notifier's: each month's trips from the calendar,
//                     and the month's time away, nights away and days off
//   pay-entries.json  what Alex types: each trip's credit, per diem and
//                     premium, each month's PPE threshold and extra lines,
//                     his settings, past months, goals and sick calls
//
// Premium (his rule, Dec 16): premium is paid only on premium credit above
// the month's PPE threshold, the highest premiums first; the rest of the
// premium credit is "trapped" and paid at trapped_rate (150%), never more
// than the trip's own premium. Lines of the 'extra' kind (HSM/SORT, RA/RS…)
// are straight-time hours added after that and don't count toward the
// threshold.

export const PREMIUMS = [150, 200, 250, 300];

const round2 = n => Math.round(n * 100) / 100;

// '23:05' or '23.08' -> hours; '' -> null; anything else -> NaN
export function parseHours(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const clock = t.match(/^(\d{1,3}):(\d{1,2})$/);
  if (clock) return Number(clock[1]) + Number(clock[2]) / 60;
  return /^\d*\.?\d+$/.test(t) ? Number(t) : NaN;
}

// 23.0833 -> '23:05'
export function hhmm(hours) {
  if (hours == null || Number.isNaN(hours)) return '';
  const minutes = Math.round(Math.abs(hours) * 60);
  return `${hours < 0 ? '-' : ''}${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

// '136:56' (the month view's way) -> hours
export const clockHours = text => {
  const m = /^(\d+):(\d{2})$/.exec(text || '');
  return m ? Number(m[1]) + Number(m[2]) / 60 : null;
};

export const money = n => n == null ? '–'
  : `${n < 0 ? '-' : ''}$${Math.round(Math.abs(n)).toLocaleString('en-US')}`;

export const nextMonth = month => {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
export const prevMonth = month => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

// The pay rate in effect in a month: the last one from that month or before
export function rateFor(settings, month) {
  const rates = [...(settings.rates || [])].sort((a, b) => a.from.localeCompare(b.from));
  let rate = rates.length ? rates[0].rate : 0;
  for (const r of rates) if (r.from <= month) rate = r.rate;
  return rate;
}

// The month's PPE threshold: its own, else the last month before that set one
export function thresholdFor(entries, month) {
  const own = ((entries.months || {})[month] || {}).threshold;
  if (own != null) return { value: own, from: null };
  const earlier = Object.keys(entries.months || {}).filter(m => m < month && entries.months[m].threshold != null).sort();
  if (!earlier.length) return { value: null, from: null };
  const from = earlier[earlier.length - 1];
  return { value: entries.months[from].threshold, from };
}

// Everything the month pays for, in the order shown: its trips (pay.json),
// what the trip before it carried in, its lines, and (his phone) what-ifs.
// Each: {id, kind: 'trip'|'carry'|'line'|'whatif', label, credit (this
// month's part), premium, perDiem, days, entered, orphan, line}
export function monthItems(month, pay, entries, whatIfs = []) {
  const entry = (entries.months || {})[month] || {};
  const saved = entry.trips || {};
  const onCalendar = (pay.trips || {})[month] || [];
  const items = [];
  const seen = new Set();
  for (const trip of onCalendar) {
    seen.add(trip.id);
    const e = saved[trip.id];
    items.push(tripItem(trip, e, false));
  }
  // Entries for trips the calendar no longer has (dropped, traded, renumbered)
  for (const [id, e] of Object.entries(saved)) {
    if (seen.has(id)) continue;
    const [trip, start] = id.split('|');
    items.push(tripItem({ id, trip, start, end: start, days: e.days ?? null }, e, true));
  }
  // The part of last month's trips flown this month
  const before = ((entries.months || {})[prevMonth(month)] || {}).trips || {};
  for (const [id, e] of Object.entries(before)) {
    if (!e.carry) continue;
    items.push({ id: `carry:${id}`, kind: 'carry', label: `${id.split('|')[0]} (carried in)`, credit: e.carry,
                 premium: e.premium || null, perDiem: 0, days: null, entered: true, orphan: false });
  }
  for (const line of entry.lines || []) {
    items.push({ id: line.id, kind: line.kind === 'extra' ? 'extra' : 'line', label: line.label || 'Line',
                 credit: line.credit ?? 0, premium: line.premium || null, perDiem: line.per_diem || 0,
                 days: line.days ?? null, entered: line.credit != null, orphan: false, line });
  }
  for (const w of whatIfs) {
    items.push({ id: w.id, kind: 'whatif', label: w.label || 'What if', credit: w.credit ?? 0,
                 premium: w.premium || null, perDiem: w.per_diem || 0, days: w.days ?? null,
                 entered: true, orphan: false, line: w });
  }
  return items;
}

function tripItem(trip, e, orphan) {
  const credit = e && e.credit != null ? round2(e.credit - (e.carry || 0)) : null;
  return { id: trip.id, kind: 'trip', label: trip.trip, trip, credit, whole: e ? e.credit ?? null : null,
           carry: e ? e.carry || 0 : 0, premium: e && e.premium ? e.premium : null,
           perDiem: e && e.per_diem ? e.per_diem : 0, days: e && e.days != null ? e.days : trip.days,
           entered: Boolean(e && e.credit != null), orphan };
}

// The month's pay, from its items (monthItems) and the settings
export function monthPay(month, items, entries) {
  const settings = entries.settings || {};
  const counted = items.filter(i => i.entered && !i.orphan);
  const credit = round2(counted.filter(i => i.kind !== 'extra').reduce((s, i) => s + i.credit, 0));
  const extras = round2(counted.filter(i => i.kind === 'extra').reduce((s, i) => s + i.credit, 0));
  const threshold = thresholdFor(entries, month);
  const trappedRate = settings.trapped_rate ?? 150;
  // Premium credit, highest premium first
  const premium = counted.filter(i => i.kind !== 'extra' && i.premium > 100 && i.credit > 0)
    .sort((a, b) => b.premium - a.premium);
  const premiumCredit = round2(premium.reduce((s, i) => s + i.credit, 0));
  const above = threshold.value == null ? premiumCredit : Math.max(0, credit - threshold.value);
  const payable = round2(Math.min(premiumCredit, above));
  let left = payable;
  let extra = 0;
  const parts = premium.map(i => {
    const paid = Math.min(i.credit, left);
    left -= paid;
    const trapped = i.credit - paid;
    const atTrapped = Math.min(trappedRate, i.premium);
    extra += paid * (i.premium - 100) / 100 + trapped * (atTrapped - 100) / 100;
    return { id: i.id, label: i.label, premium: i.premium, paid: round2(paid), trapped: round2(trapped), trappedAt: atTrapped };
  });
  extra = round2(extra);
  const straight = round2(credit + extra + extras);
  const rate = rateFor(settings, month);
  const gross = straight * rate;
  const perDiem = round2(counted.reduce((s, i) => s + (i.perDiem || 0), 0));
  const takeHome = gross * (settings.take_home ?? 0.57) + perDiem;
  const advanceHours = Math.min(straight, settings.advance_hours ?? 37.5);
  const checkRate = settings.check_take_home ?? 0.62;
  const days = counted.filter(i => i.kind === 'trip' || i.kind === 'whatif').reduce((s, i) => s + (i.days || 0), 0);
  const tripCredit = counted.filter(i => i.kind === 'trip' || i.kind === 'whatif').reduce((s, i) => s + i.credit, 0);
  return {
    month, credit, extras, straight, rate, gross, perDiem, takeHome,
    afterExpenses: takeHome - (settings.expenses ?? 0),
    yearPace: gross * 12,
    ppe: { threshold: threshold.value, thresholdFrom: threshold.from, premiumCredit, payable,
           trapped: round2(premiumCredit - payable), extra, parts },
    checks: {
      advance: { gross: advanceHours * rate, net: advanceHours * rate * checkRate },
      rest: { gross: (straight - advanceHours) * rate, net: (straight - advanceHours) * rate * checkRate + perDiem },
    },
    perDay: days ? tripCredit / days : null,
    missing: items.filter(i => i.kind === 'trip' && !i.entered && !i.orphan).length,
  };
}

// A year, month by month: months tracked on the page (from track_from on, or
// any month the page has trips or entries for) are worked out; earlier ones
// come from the history his spreadsheet had. stats: pay.json's month stats.
export function yearRows(year, pay, entries) {
  const settings = entries.settings || {};
  const trackFrom = settings.track_from || '9999-99';
  const rows = [];
  for (let m = 1; m <= 12; m++) {
    const month = `${year}-${String(m).padStart(2, '0')}`;
    const stats = (pay.stats || {})[month] || null;
    const tracked = month >= trackFrom
      && Boolean(((pay.trips || {})[month] || []).length || (entries.months || {})[month] || stats);
    if (tracked) {
      const p = monthPay(month, monthItems(month, pay, entries), entries);
      rows.push({ month, tracked: true, credit: p.straight, pay: p.gross, perDiem: p.perDiem,
                  daysOff: stats ? stats.days_off : null, nights: stats ? stats.nights : null,
                  tafh: stats ? clockHours(stats.tafh) : null, missing: p.missing });
      continue;
    }
    const h = (entries.history || {})[month];
    rows.push(h ? { month, tracked: false, credit: h.credit, pay: h.pay ?? (h.credit || 0) * rateFor(settings, month),
                    perDiem: h.per_diem ?? null, daysOff: h.days_off ?? null, daysWorked: h.days_worked ?? null,
                    nights: h.nights ?? null, tafh: null, line: h.line, note: h.note }
                : { month, tracked: false, credit: null, pay: null, perDiem: null, daysOff: null, nights: null, tafh: null });
  }
  return rows;
}

const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
function avg(rows, key) {
  const have = rows.filter(r => r[key] != null);
  return have.length ? sum(have, key) / have.length : null;
}

// The year's totals and averages (over the months that have the figure)
export function yearTotals(year, rows, entries) {
  const settings = entries.settings || {};
  const withPay = rows.filter(r => r.credit != null);
  const pay = sum(withPay, 'pay');
  const monthlyPerDiem = rows.some(r => r.perDiem != null) ? sum(rows, 'perDiem') : null;
  const perDiem = monthlyPerDiem ?? ((entries.year_per_diem || {})[String(year)] ?? null);
  const retirement = settings.retirement ?? 0.15;
  return {
    months: withPay.length,
    pay, perDiem,
    credit: sum(withPay, 'credit'), creditAvg: avg(withPay, 'credit'),
    daysOff: sum(rows, 'daysOff'), daysOffAvg: avg(rows, 'daysOff'),
    nights: sum(rows, 'nights'), nightsAvg: avg(rows, 'nights'),
    tafh: rows.some(r => r.tafh != null) ? sum(rows, 'tafh') : null, tafhAvg: avg(rows, 'tafh'),
    totalComp: pay * (1 + retirement) + (perDiem || 0),
    bonus: Math.max(0, pay - (settings.bonus_over ?? Infinity)) * retirement,
  };
}

// The year's goal: the credit it takes, and what's left for each month from
// `month` (this month) on. Credit already in is the months before this one.
export function goalPlan(year, goal, rows, entries, month) {
  if (!goal) return null;
  const settings = entries.settings || {};
  const rate = rateFor(settings, `${year}-12`);
  const retirement = settings.retirement ?? 0.15;
  const needed = goal / (1 + retirement) / rate;
  const done = rows.filter(r => r.month < month && r.credit != null);
  const credited = sum(done, 'credit');
  const monthsLeft = rows.filter(r => r.month >= month).length;
  return { goal, rate, needed, credited, remaining: needed - credited, monthsLeft,
           perMonth: monthsLeft ? Math.max(0, needed - credited) / monthsLeft : null };
}
