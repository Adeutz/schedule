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
// premium credit is "trapped": paid at straight time only (trapped_rate
// 100%) until more credit past the threshold releases it, an hour for each
// hour credited. Lines of the 'extra' kind (HSM/SORT, RA/RS…)
// are straight-time hours added after that and don't count toward the
// threshold.

export const PREMIUMS = [150, 200, 250, 300];

const round2 = n => Math.round(n * 100) / 100;

// '23:05' or '23.08' (or '18': whole hours) -> hours; '' -> null; anything
// else, minutes of 60 or more included, -> NaN
export function parseHours(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const clock = t.match(/^(\d{1,3}):(\d{2})$/);
  if (clock) return Number(clock[2]) < 60 ? Number(clock[1]) + Number(clock[2]) / 60 : NaN;
  return /^\d*\.?\d+$/.test(t) ? Number(t) : NaN;
}

// What an hours field shows as he types on the number pad (it has no colon):
// the last two digits are minutes — '2305' -> '23:05', '530' -> '5:30';
// one or two digits stay as typed (whole hours). Text with a dot (pasted
// decimals) is left alone.
export function withColon(text) {
  if (String(text).includes('.')) return text;
  const digits = String(text).replace(/\D/g, '').slice(0, 5);
  return digits.length <= 2 ? digits : `${digits.slice(0, -2)}:${digits.slice(-2)}`;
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

// He's paid by the airline's bid months (Jan 2), which aren't quite the
// calendar's: January ends on the 30th, and February takes in January 31 and
// March 1. (pay_page.py's pay_month and pay_days are the same.)
export const BID_DAYS = { '01': ['01-01', '01-30'], '02': ['01-31', '03-01'], '03': ['03-02', '03-31'] };

// The month a day is paid in: '2027-01-31' -> '2027-02'
export const payMonth = day => ['01-31', '03-01'].includes(day.slice(5)) ? `${day.slice(0, 4)}-02` : day.slice(0, 7);

// A pay month's first and last day: '2027-02' -> ['2027-01-31', '2027-03-01']
export function payDays(month) {
  const [y, m] = month.split('-').map(Number);
  const own = BID_DAYS[month.slice(5)];
  return own ? own.map(day => `${y}-${day}`) : [`${month}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)];
}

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

// A trip's credit, estimated from the calendar until Alex types the real
// one (his rules, Dec 16): the most of its block time (block out to block
// in, each leg; deadheads at deadhead_pct), a minimum of min_day each day of
// it (a day with no flying still pays min_day), and its time away from base
// (report to release) divided by tafb_divisor. A reserve day pays
// reserve_day. All-day codes (TRP…) can't be estimated.
export const ESTIMATE = { min_day: 5, tafb_divisor: 3.5, reserve_day: 3.89, deadhead_pct: 100 };

function datesOf(start, end) {
  const out = [];
  for (let d = new Date(`${start}T12:00Z`); d <= new Date(`${end || start}T12:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

// '2026-12-30' + 3 -> '2027-01-02'
export function addDays(day, n) {
  const d = new Date(`${day}T12:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function estimate(trip, settings = {}) {
  if (!trip || trip.allday) return null;
  const s = { ...ESTIMATE };
  for (const k of Object.keys(ESTIMATE)) if (settings[k] != null) s[k] = settings[k];
  if (trip.reserve) {
    return { credit: s.reserve_day * (trip.days || 1), how: `reserve, ${hhmm(s.reserve_day)} a day` };
  }
  if (!trip.block) return null;
  const day = d => { const [fly, ride] = trip.block[d] || [0, 0]; return fly + ride * s.deadhead_pct / 100; };
  const dates = datesOf(trip.start, trip.end);
  const block = dates.reduce((sum, d) => sum + day(d), 0);
  const minimum = dates.reduce((sum, d) => sum + Math.max(day(d), s.min_day), 0);
  const tafb = trip.tafb ? trip.tafb / s.tafb_divisor : 0;
  const ways = [['block time', block], [`${hhmm(s.min_day)} a day minimum`, minimum], [`time away ÷ ${s.tafb_divisor}`, tafb]];
  const [how, credit] = ways.reduce((best, way) => way[1] > best[1] + 1e-9 ? way : best);
  return { credit: Math.round(credit * 10000) / 10000, how, block, minimum, tafb };
}

// A trip into the next month is paid by its days (Alex's rule, Dec 16): its
// days in the month it starts there, the rest the month after, at straight
// time.
const shareHere = (trip, whole) =>
  trip && trip.crosses && trip.days ? whole * (trip.days_here ?? trip.days) / trip.days : whole;

// Such a trip at a premium: the premium on the whole trip is paid in the month
// it starts, as "PPE carryover" (his sheet's PPEXOVER) — straight-time hours
// outside the threshold, so none of the trip is among the month's premium
// credit (his rule, Dec 16; worked out so since Jan 2: a 20:00 trip at 150%
// with 2 of its 4 days here pays 10:00 + 10:00 here, 10:00 next month).
function ppeCarryover(item, name, more) {
  item.premiumCarried = true;
  return { id: `ppex:${item.id}`, kind: 'extra', label: `${item.label} PPE carryover`, date: item.date,
           credit: round2(item.whole * (item.premium - 100) / 100), premium: null, perDiem: 0, days: null,
           entered: true, orphan: false, auto: true, ppe: { hours: item.whole, premium: item.premium, trip: name }, ...more };
}

// Everything the month pays for, each on the day it starts (date; null for
// lines that belong to the month as a whole): its trips and all-day codes
// (pay.json), the PPE carryover of those running into next month, the days
// last month's trips ran into this one, its lines, and (his phone) what-ifs.
// Months are the ones he's paid by (payMonth).
// Each: {id, kind: 'trip'|'carry'|'line'|'extra'|'whatif', label, date,
// credit (this month's part), premium, perDiem, days, entered, orphan,
// entryMonth / entryId (where its entry is kept), line, auto}
export function monthItems(month, pay, entries, whatIfs = []) {
  const months = entries.months || {};
  const entry = months[month] || {};
  const saved = entry.trips || {};
  const onCalendar = (pay.trips || {})[month] || [];
  const items = [];
  const seen = new Set();
  const settings = entries.settings || {};
  const add = (trip, e, orphan) => {
    const item = tripItem(trip, e, month, orphan, settings);
    items.push(item);
    if (item.entered && !orphan && item.premium > 100 && item.carry > 0) items.push(ppeCarryover(item, trip.trip));
  };
  for (const trip of onCalendar) {
    seen.add(trip.id);
    add(trip, saved[trip.id], false);
  }
  // Entries for what the calendar no longer has: a trip dropped, traded or
  // renumbered isn't paid; an all-day code (TRP…) still is — a TRP day pays
  // even when a pickup takes its place on the calendar (Alex, Dec 16)
  for (const [id, e] of Object.entries(saved)) {
    if (seen.has(id)) continue;
    const [trip, start] = id.split('|');
    const kept = Boolean(e.allday);
    add({ id, trip, start, end: e.end || start, days: e.days ?? 1, days_here: e.days ?? 1, allday: kept, name: e.name, kept }, e, !kept);
  }
  // The days last month's trips ran into this one
  const before = prevMonth(month);
  const [first] = payDays(month);
  for (const trip of (pay.trips || {})[before] || []) {
    if (!trip.crosses || payMonth(trip.end) < month) continue;
    const e = ((months[before] || {}).trips || {})[trip.id];
    const typed = e && e.credit != null;
    const est = typed ? null : estimate(trip, settings);
    const whole = typed ? e.credit : est ? est.credit : null;
    items.push({ id: `carry:${trip.id}`, kind: 'carry', label: trip.trip, trip, date: first,
                 credit: whole == null ? null : round2(whole - shareHere(trip, whole)), premium: null, perDiem: 0,
                 days: trip.days - (trip.days_here ?? trip.days), entered: typed, estimated: Boolean(est), est,
                 orphan: false, entryMonth: before, entryId: trip.id, e });
  }
  for (const line of entry.lines || []) {
    items.push({ id: line.id, kind: line.kind === 'extra' ? 'extra' : 'line', label: line.label || 'Line',
                 date: line.date || null, credit: line.credit ?? 0, premium: line.premium || null,
                 perDiem: line.per_diem || 0, days: line.days ?? null, entered: line.credit != null, orphan: false, line });
  }
  // What-ifs (his phone): a trip he might pick up, or one he might swap a
  // trip of his for — the trip it replaces is out of the what-if's pay. One
  // running into next month is paid like a trip: its days here, all of its
  // premium now as PPE carryover; last month's what-ifs running into this one
  // bring their last days here, at straight time. (whatIfs may hold last
  // month's too: those dated before this month are the carried ones.)
  const swappedBy = new Map();
  for (const w of whatIfs) {
    if (w.replaces) swappedBy.set(w.replaces, w.id);
    if (!w.date) {
      items.push({ id: w.id, kind: 'whatif', label: w.label || 'What if', date: null, credit: w.credit ?? 0,
                   premium: w.premium || null, perDiem: w.per_diem || 0, days: w.days ?? null,
                   entered: true, orphan: false, line: w, replaces: w.replaces || null, whatIfId: w.id });
      continue;
    }
    const total = Math.max(1, Math.round(w.days || 1));
    const dates = datesOf(w.date, addDays(w.date, total - 1));
    const here = dates.filter(d => payMonth(d) === month).length;
    if (!here) continue;
    const whole = w.credit ?? 0;
    if (w.date < first) {
      items.push({ id: `carry:${w.id}`, kind: 'whatif', label: w.label || 'What if', date: first,
                   credit: round2(whole * here / total), premium: null, perDiem: 0, days: here,
                   entered: true, orphan: false, line: w, carried: true, entryMonth: payMonth(w.date), whatIfId: w.id });
      continue;
    }
    const credit = here < total ? round2(whole * here / total) : whole;
    const carry = round2(whole - credit);
    const item = { id: w.id, kind: 'whatif', label: w.label || 'What if', date: w.date, credit, whole, carry, total,
                   premium: w.premium || null, perDiem: w.per_diem || 0, days: w.days != null ? here : null,
                   entered: true, orphan: false, line: w, replaces: w.replaces || null, whatIfId: w.id };
    items.push(item);
    if (w.premium > 100 && carry > 0) {
      items.push(ppeCarryover(item, w.replaces ? `what-if swap for ${w.replacesLabel || 'a trip'}` : 'what-if pickup',
                              { whatIf: true, whatIfId: w.id }));
    }
  }
  // A swapped trip is out, with its PPE carryover, and its last days next month
  for (const item of items) {
    const tripId = item.kind === 'carry' || (item.kind === 'extra' && item.auto && !item.whatIf)
      ? item.id.replace(/^(ppex|carry):/, '') : item.kind === 'trip' ? item.id : null;
    if (tripId && swappedBy.has(tripId)) {
      item.swappedOut = true;
      item.swappedBy = swappedBy.get(tripId);
    }
  }
  // In day order (the month's own lines, with no day, last)
  return items.map((item, n) => [item, n])
    .sort(([a, i], [b, j]) => (a.date || '9999').localeCompare(b.date || '9999') || i - j)
    .map(([item]) => item);
}

function tripItem(trip, e, month, orphan, settings) {
  const typed = Boolean(e && e.credit != null);
  const est = typed || orphan ? null : estimate(trip, settings);
  const whole = typed ? e.credit : est ? est.credit : null;
  const here = whole == null ? null : round2(shareHere(trip, whole));
  return { id: trip.id, kind: 'trip', label: trip.trip, trip, date: trip.start, credit: here, whole,
           carry: whole == null ? 0 : round2(whole - here), premium: e && e.premium ? e.premium : null,
           perDiem: e && e.per_diem ? e.per_diem : 0,
           days: trip.crosses ? trip.days_here : e && e.days != null ? e.days : trip.days,
           entered: typed, estimated: Boolean(est), est, orphan, entryMonth: month, entryId: trip.id, e };
}

// The premium by level, as his pay report lists it: [{premium: 250, hours:
// 31.92, extra: 47.88}, …, {trapped: true, premium: 200, hours, extra,
// worth}] — each level's paid hours and what they add, then what's trapped
// at each trip's premium: what it adds now (nothing, at trapped_rate 100%)
// and what it's worth once released
function premiumLevels(parts) {
  const paid = new Map();
  const trapped = new Map();
  for (const part of parts) {
    if (part.paid) {
      const level = paid.get(part.premium) || { premium: part.premium, hours: 0, extra: 0 };
      level.hours += part.paid;
      level.extra += part.paid * (part.premium - 100) / 100;
      paid.set(part.premium, level);
    }
    if (part.trapped) {
      const level = trapped.get(part.premium) || { premium: part.premium, hours: 0, extra: 0, worth: 0, trapped: true };
      level.hours += part.trapped;
      level.extra += part.trapped * (part.trappedAt - 100) / 100;
      level.worth += part.trapped * (part.premium - 100) / 100;
      trapped.set(part.premium, level);
    }
  }
  // Paid as his pay report lists it (lowest first); trapped highest first (his choice)
  return [...[...paid.values()].sort((a, b) => a.premium - b.premium),
          ...[...trapped.values()].sort((a, b) => b.premium - a.premium)];
}

// The days he went to work in the month (Alex, Dec 16): each day of a trip,
// layovers included, and sim or ground school — not unused reserve (a
// reserve day with no flying), and not TRP or the other all-day codes
export function daysWorked(month, items) {
  const days = new Set();
  const [first] = payDays(month);
  const used = trip => !trip.reserve || Object.values(trip.block || {}).some(([fly, ride]) => fly + ride > 0);
  const add = (from, count) => {
    for (let n = 0, d = new Date(`${from}T12:00Z`); n < count; n++, d.setUTCDate(d.getUTCDate() + 1)) {
      const day = d.toISOString().slice(0, 10);
      if (payMonth(day) === month) days.add(day);
    }
  };
  for (const item of items) {
    if (item.kind === 'whatif' && item.date) {
      add(item.date, Math.max(1, Math.round(item.days || 1)));
      continue;
    }
    const trip = item.trip;
    if (!trip || trip.allday || item.orphan || !['trip', 'carry'].includes(item.kind) || !used(trip)) continue;
    const from = item.kind === 'carry' ? first : trip.start;
    for (let d = new Date(`${from}T12:00Z`); d <= new Date(`${trip.end || trip.start}T12:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
      const day = d.toISOString().slice(0, 10);
      if (payMonth(day) === month) days.add(day);
    }
  }
  return days.size;
}

// The month's pay, from its items (monthItems) and the settings
export function monthPay(month, items, entries) {
  const settings = entries.settings || {};
  const counted = items.filter(i => (i.entered || i.estimated) && !i.orphan);
  const credit = round2(counted.filter(i => i.kind !== 'extra').reduce((s, i) => s + i.credit, 0));
  const extras = round2(counted.filter(i => i.kind === 'extra').reduce((s, i) => s + i.credit, 0));
  const threshold = thresholdFor(entries, month);
  const trappedRate = settings.trapped_rate ?? 100;
  // Premium credit, highest premium first (not a trip running into next
  // month: all of its premium is its PPE carryover, among the extras)
  const premium = counted.filter(i => i.kind !== 'extra' && i.premium > 100 && i.credit > 0 && !i.premiumCarried)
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
  // What each item earns, its premium included — so each day shows its pay
  const rate0 = rateFor(settings, month);
  const itemPay = {};
  for (const i of counted) itemPay[i.id] = i.credit * rate0;
  for (const part of parts) {
    itemPay[part.id] += (part.paid * (part.premium - 100) + part.trapped * (part.trappedAt - 100)) / 100 * rate0;
  }
  const straight = round2(credit + extra + extras);
  const rate = rateFor(settings, month);
  const gross = straight * rate;
  const perDiem = round2(counted.reduce((s, i) => s + (i.perDiem || 0), 0));
  // His blunt estimate (Dec 16): take_home (58%) of gross, the per diem on top (not taxed)
  const blunt = settings.take_home ?? 0.58;
  const takeHome = gross * blunt + perDiem;
  const advanceHours = Math.min(straight, settings.advance_hours ?? 37.5);
  const flown = counted.filter(i => ['trip', 'carry', 'whatif'].includes(i.kind) && !(i.trip && i.trip.allday));
  const days = flown.reduce((s, i) => s + (i.days || 0), 0);
  const tripCredit = flown.reduce((s, i) => s + i.credit, 0);
  return {
    month, credit, extras, straight, rate, gross, perDiem, takeHome, itemPay, daysWorked: daysWorked(month, items),
    // Each extra on its own, as his pay report lists them: a PPE carryover
    // with its trip, hours and premium (ppe), or a line he added (HSM/SORT…)
    extraList: counted.filter(i => i.kind === 'extra')
      .map(i => ({ id: i.id, label: i.label, credit: i.credit, ppe: i.ppe || null, whatIf: Boolean(i.whatIf) })),
    // Last month's trips' days paid here (straight time, in the total credit)
    carryIn: round2(counted.filter(i => i.kind === 'carry' || i.carried).reduce((s, i) => s + i.credit, 0)),
    afterExpenses: takeHome - (settings.expenses ?? 0),
    yearPace: gross * 12,
    ppe: { threshold: threshold.value, thresholdFrom: threshold.from, premiumCredit, payable,
           trapped: round2(premiumCredit - payable), extra, parts, levels: premiumLevels(parts) },
    // Two checks for a month's flying (Alex, Dec 16): the small one, always
    // advance_hours (37:30); the big one, everything else — the rest of the
    // credit, all premium and extra pay — plus the per diem (not taxed)
    checks: {
      small: { hours: advanceHours, gross: advanceHours * rate, net: advanceHours * rate * blunt },
      big: { hours: straight - advanceHours, gross: (straight - advanceHours) * rate,
             net: (straight - advanceHours) * rate * blunt + perDiem },
    },
    perDay: days ? tripCredit / days : null,
    missing: items.filter(i => (i.kind === 'trip' || i.kind === 'carry') && !i.entered && !i.estimated && !i.orphan).length,
    estimates: items.filter(i => i.estimated && !i.entered && !i.orphan).length,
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
                  daysOff: stats ? stats.days_off : null, daysWorked: p.daysWorked, nights: stats ? stats.nights : null,
                  tafh: stats ? clockHours(stats.tafh) : null, missing: p.missing });
      continue;
    }
    const h = (entries.history || {})[month];
    rows.push(h ? { month, tracked: false, credit: h.credit, pay: h.pay ?? (h.credit || 0) * rateFor(settings, month),
                    perDiem: h.per_diem ?? null, daysOff: h.days_off ?? null, nights: h.nights ?? null, tafh: null,
                    line: h.line, note: h.note }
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

// Work stats from each day the notifier worked out from the calendar
// (pay.json's 'days': {date: [minutes away, night away 0/1, worked 0/1]}):
// days worked, and per month, days worked, nights away and time away from
// home, over a span (Alex, Dec 16):
// 'ytd' from Jan 1 to the end of what AIMS has published (that month's end,
// not today; never past Dec 31), or '12' the last 12 months, this month
// included, to its end. pay.days runs through the last day AIMS has. Months
// for the averages are calendar months (a part month as its share).
export function workStats(pay, mode, today) {
  const iso = d => d.toISOString().slice(0, 10);
  const days = Object.keys(pay.days || {}).sort();
  const known = days.length ? days[days.length - 1] : iso(today);
  const year = today.getUTCFullYear(), m0 = today.getUTCMonth();
  const start = mode === 'ytd' ? `${year}-01-01` : iso(new Date(Date.UTC(year, m0 - 11, 1)));
  const last = mode === 'ytd' ? `${year}-12-31` : iso(new Date(Date.UTC(year, m0 + 1, 0)));
  const end = known < last ? (known < iso(today) ? iso(today) : known) : last;
  let minutes = 0, nights = 0, worked = 0, counted = 0;
  for (const [day, [away, night, work]] of Object.entries(pay.days || {})) {
    if (day < start || day > end) continue;
    minutes += away;
    nights += night;
    worked += work;
    counted++;
  }
  const a = new Date(`${start}T00:00Z`), z = new Date(`${end}T00:00Z`);
  const inMonth = new Date(Date.UTC(z.getUTCFullYear(), z.getUTCMonth() + 1, 0)).getUTCDate();
  const months = (z.getUTCFullYear() - a.getUTCFullYear()) * 12 + z.getUTCMonth() - a.getUTCMonth() + z.getUTCDate() / inMonth;
  return { start, end, days: Math.round((z - a) / 864e5) + 1, counted, worked, nights, tafh: minutes / 60, months,
           perMonth: { worked: worked / months, nights: nights / months, tafh: minutes / 60 / months } };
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


// ── Taxes: each check's net, worked out (Alex, Dec 16), beside his 58% ─────
// Federal: IRS Publication 15-T (2027), Worksheet 1A, the Annual Percentage
// Method tables for a 2020-or-later W-4, married filing jointly: rows [at
// least, tentative amount, percentage of the excess]. Minnesota: its 2027
// withholding computer formula, $5,500 an allowance, married chart rows
// [over, add, percentage of the excess]. A check counts in the year it's
// paid; 2026's checks use the 2027 tables with 2026's limits (approximate).
const FED_2027_MFJ = [[0, 0, 0], [20300, 0, 0.10], [45900, 2560, 0.12], [124350, 11974, 0.22], [238550, 37098, 0.24],
                      [436950, 84714, 0.32], [549400, 120698, 0.35], [813950, 213290.5, 0.37]];
const FED_2027_MFJ_STEP2 = [[0, 0, 0], [16600, 0, 0.10], [29400, 1280, 0.12], [68625, 5987, 0.22], [125725, 18549, 0.24],
                            [224925, 42357, 0.32], [281150, 60349, 0.35], [413425, 106645.25, 0.37]];
const MN_2027_MARRIED = [[15100, 0, 0.0535], [65380, 2689.98, 0.068], [214850, 12853.94, 0.0785], [363990, 24561.43, 0.0985]];
export const TAX_YEARS = {
  2027: { fed: FED_2027_MFJ, fedStep2: FED_2027_MFJ_STEP2, fedAdjust: 12900, mn: MN_2027_MARRIED, mnAllowance: 5500,
          ssBase: 192300, k401: 25500 },
  2026: { fed: FED_2027_MFJ, fedStep2: FED_2027_MFJ_STEP2, fedAdjust: 12900, mn: MN_2027_MARRIED, mnAllowance: 5500,
          ssBase: 184500, k401: 24500, approximate: true },
};
const PERIODS = 24;                       // paid twice a month
const MEDICARE_EXTRA_OVER = 200000;       // the employer withholds 0.9% more on wages past this in a year

function bracket(rows, x) {
  if (x < rows[0][0]) return 0;
  let row = rows[0];
  for (const r of rows) if (x >= r[0]) row = r;
  return row[1] + (x - row[0]) * row[2];
}

export const TAX_DEFAULTS = { step2: false, step3: 0, step4a: 0, step4b: 0, step4c: 0, mn_allowances: 0,
                              pretax: 600, after_tax: 0, dues_pct: 0, k401: [{ from: '2027-01', pct: 30 }] };

// One check: what comes out of it and its net (per diem not included)
export function checkTaxes(gross, paidOn, ytd, tax) {
  const year = Number(paidOn.slice(0, 4));
  const T = TAX_YEARS[year] || TAX_YEARS[2027];
  const t = { ...TAX_DEFAULTS, ...(tax || {}) };
  const rates = [...(t.k401 || [])].sort((a, b) => a.from.localeCompare(b.from));
  let pct = 0;
  for (const r of rates) if (r.from <= paidOn.slice(0, 7)) pct = r.pct;
  const k401 = Math.max(0, Math.min(gross * pct / 100, T.k401 - ytd.k401));
  const pretax = Math.min(t.pretax || 0, Math.max(0, gross - k401));
  const fica = Math.max(0, gross - pretax);                 // pre-tax benefits (a cafeteria plan, the HSA) aren't FICA wages; the 401(k) is
  const wages = Math.max(0, gross - k401 - pretax);         // federal and Minnesota taxable wages
  const annual = Math.max(0, wages * PERIODS + (t.step4a || 0) - (t.step4b || 0) - (t.step2 ? 0 : T.fedAdjust));
  const fed = gross > 0 ? Math.max(0, bracket(t.step2 ? T.fedStep2 : T.fed, annual) / PERIODS - (t.step3 || 0) / PERIODS) + (t.step4c || 0) : 0;
  const ss = 0.062 * Math.max(0, Math.min(fica, T.ssBase - ytd.fica));
  const over = Math.max(0, Math.min(fica, ytd.fica + fica - MEDICARE_EXTRA_OVER));
  const medicare = 0.0145 * fica + 0.009 * over;
  const mnAnnual = Math.max(0, wages * PERIODS - (t.mn_allowances || 0) * T.mnAllowance);
  const mn = bracket(T.mn, mnAnnual) / PERIODS;
  // After taxes: union dues (ALPA: a % of gross) and anything else a check
  const afterTax = gross > 0 ? (t.after_tax || 0) + gross * (t.dues_pct || 0) / 100 : 0;
  const net = gross - k401 - pretax - fed - ss - medicare - mn - afterTax;
  return { year, gross, k401, pretax, fed, ss, medicare, mn, afterTax, net, approximate: Boolean(T.approximate) };
}

// A month's gross on each check: worked out here for months tracked (or as
// given, for a what-if), else from his spreadsheet's months
function monthChecks(m, pay, entries, override) {
  if (override && override.month === m) return override;
  const settings = entries.settings || {};
  if (m >= (settings.track_from || '9999-99')) {
    const p = monthPay(m, monthItems(m, pay, entries), entries);
    return { small: p.checks.small.gross, big: p.checks.big.gross };
  }
  const h = (entries.history || {})[m];
  if (!h) return { small: 0, big: 0 };
  const gross = h.pay ?? (h.credit || 0) * rateFor(settings, m);
  const small = Math.min(gross, (settings.advance_hours ?? 37.5) * rateFor(settings, m));
  return { small, big: gross - small };
}

// The month's two checks, taxes worked out with the year to date before
// each (every check paid that year before it: the small one on the 22nd,
// the big one on the 7th of the next month). override: {month, small, big}
export function taxedChecks(month, pay, entries, override) {
  const tax = (entries.settings || {}).tax;
  const checks = [];
  let m = `${Number(month.slice(0, 4)) - 1}-01`;
  while (m <= month) {
    const g = monthChecks(m, pay, entries, override);
    checks.push({ paid: `${m}-22`, gross: g.small, month: m, kind: 'small' },
                { paid: `${nextMonth(m)}-07`, gross: g.big, month: m, kind: 'big' });
    m = nextMonth(m);
  }
  checks.sort((a, b) => a.paid.localeCompare(b.paid));
  const ytd = {};
  const out = {};
  for (const c of checks) {
    const year = c.paid.slice(0, 4);
    const so = ytd[year] || (ytd[year] = { fica: 0, k401: 0 });
    const taxed = checkTaxes(c.gross, c.paid, so, tax);
    so.fica += Math.max(0, taxed.gross - taxed.pretax);
    so.k401 += taxed.k401;
    if (c.month === month) out[c.kind] = { ...taxed, paid: c.paid };
  }
  return out;
}
