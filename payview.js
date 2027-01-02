// Pay, in the Month view (Alex's choice, Dec 16): the day picked on the
// calendar shows what it pays under its details — tap a trip there to enter
// its credit, premium and per diem (its days are known) — and below the day,
// the month's pay: its totals, each trip and what it pays, then the year,
// his goal, sick calls and settings. Both of them see it; only his phone
// changes it: his entries go straight to the page's repo (pay-entries.json,
// github.js), encrypted with her key like everything here. What-ifs (a trip
// he's thinking of picking up) stay on his phone.
import { fromBase64, open, seal } from './crypto.js';
import { readFile, readRaw, update, unreachable } from './github.js';
import {
  PREMIUMS, ESTIMATE, parseHours, withColon, hhmm, money, nextMonth, prevMonth, monthItems, monthPay, yearRows, yearTotals,
  goalPlan, rateFor, thresholdFor, workStats, taxedChecks, TAX_DEFAULTS, BID_DAYS, payMonth, payDays, addDays,
} from './pay.js';

const WHAT_IFS = 'pay-what-ifs';        // {month: [what-if, ...]}, on his phone only
const SPAN = 'pay-stats-span';           // 'ytd' or '365': the work stats' period, each phone its own
const UNITS = 'pay-units';
const NET = 'pay-net';                  // '58' (his blunt %) or 'tax' (worked out): how net pay is shown, each phone its own              // 'hm' (23:05, his choice) or 'dec' (23.08), each phone its own
const ENTRIES = 'pay-entries.json';
let el = null;                          // the month's pay, below the day
let dayEl = null;                       // the picked day's pay, inside its details
let pay = null;                         // pay.json opened
let entries = null;                     // pay-entries.json opened
let ctx = null;                         // {herKey: {salt, key}, kdf, edit: {repo, token, file, committer} | null}
let goTo = null;                        // goTo(date): the calendar picks that day
let shown = null;                       // '2026-12': the month the calendar shows
let month = null;                       // '2026-12': the month whose pay shows (focus)
let date = null;                        // '2026-12-15': the day picked
let year = null;
let editing = null;                     // {key, scope: 'day'|'list', kind, item, date}
let status = '';
let loadedFor = null;
// Earlier versions of a month's pay (Alex, Dec 17; his phone only): kept by
// the notifier each time the month's pay changed, in pay-copies-YYYY-MM.json
// sealed with his key. copies[month]: {loading} | {list} | {error}
const copies = {};
let oldCopy = null;                     // {month, copy}: an earlier version showing instead of today's
let frozen = false;                     // drawing an earlier version: nothing to change, no what-ifs
const COPIES_FROM = '2026-12-17';       // the first day versions were kept

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const thisMonth = () => payMonth(todayIso());
const monthName = (m, style = 'long') => new Date(`${m}-15T12:00`).toLocaleDateString('en-US', { month: style, year: 'numeric' });
const shortMonth = m => new Date(`${m}-15T12:00`).toLocaleDateString('en-US', { month: 'short' });
const dayName = d => new Date(`${d}T12:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const shortDay = d => new Date(`${d}T12:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
// 1650 -> '1650', 83.20 -> '83.2', 5.00 -> '5' (zeros dropped after the point only)
const num = (n, digits = 2) => n == null ? '–'
  : Number(n).toFixed(digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const canEdit = () => Boolean(ctx && ctx.edit) && !frozen;
const hisPhone = () => Boolean(ctx && ctx.edit && ctx.hisKey);
const decimal = () => { try { return localStorage.getItem(UNITS) === 'dec'; } catch { return false; } };
const taxMode = () => { try { return localStorage.getItem(NET) === 'tax'; } catch { return false; } };
const bluntPct = () => Math.round(((entries.settings || {}).take_home ?? 0.58) * 100);
// The month's net the way this phone shows it: {small, big (per diem in), takeHome, label}
function nets(m, p, override) {
  if (!taxMode()) {
    return { small: p.checks.small.net, big: p.checks.big.net, takeHome: p.takeHome, label: `${bluntPct()}%` };
  }
  const t = taxedChecks(m, pay, entries, override);
  return { small: t.small.net, big: t.big.net + p.perDiem, takeHome: t.small.net + t.big.net + p.perDiem, label: 'taxes', taxed: t };
}
// Hours as this phone shows them: 23:05, or 23.08
const hrs = n => n == null ? '–' : decimal() ? num(n) : hhmm(n);
const trackFrom = () => ((entries && entries.settings) || {}).track_from || '0000-00';

// A small way to build the page: h('p', {class: 'sub'}, 'text', child…)
function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid instanceof Node ? kid : String(kid));
  return node;
}

// (by the month each is paid in, whichever it was saved under)
function savedWhatIfs() {
  const all = {};
  try {
    for (const [m, list] of Object.entries(JSON.parse(localStorage.getItem(WHAT_IFS)) || {})) {
      for (const w of list) (all[w.date ? payMonth(w.date) : m] ||= []).push(w);
    }
  } catch {}
  return all;
}
function keepWhatIfs(all) {
  try {
    localStorage.setItem(WHAT_IFS, JSON.stringify(all));
  } catch {}
}
const whatIfsFor = m => canEdit() ? savedWhatIfs()[m] || [] : [];

// ── Reading and saving his entries ──────────────────────────────────────────
const herKey = () => fromBase64(ctx.herKey.key);

// Offline (Alex, Dec 18: what-ifs in airplane mode): his phone keeps what it
// last read from GitHub (github.js), and shows that, saying so
const READ_AT = 'pay-entries-read';     // when his phone last had his entries from GitHub
let offline = false;
const markRead = () => { try { localStorage.setItem(READ_AT, new Date().toISOString()); } catch {} };

// A file as the page (or, offline, this phone's copy of it) has it; null if none
async function pageCopy(name) {
  const response = await fetch(`${name}?t=${Date.now()}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function loadEntries() {
  if (canEdit()) {                       // his phone asks GitHub itself: the page's copy can be a minute behind
    try {
      const got = await readFile(ctx.edit, ENTRIES);
      entries = got ? await open(got.data, herKey()) : null;
      offline = false;
      markRead();
      return;
    } catch (e) {
      if (!unreachable(e)) throw e;
      offline = true;                    // no connection: the copy kept on this phone
    }
  }
  const box = await pageCopy(ENTRIES);
  entries = box ? await open(box, herKey()) : null;
}

// A change to his entries, made to the newest copy and saved
async function save(change, what = 'Saved') {
  if (!canEdit()) return;
  status = 'Saving…';
  draw();
  try {
    let fresh = null;
    await update(ctx.edit, ENTRIES, async box => {
      fresh = box ? await open(box, herKey()) : entries;
      change(fresh);
      return seal(fresh, herKey(), (box && box.kdf) || ctx.kdf);
    });
    entries = fresh;
    status = what;
    editing = null;
    offline = false;
    markRead();
  } catch (e) {
    status = e.status === 401 || e.status === 403 ? `Couldn't save. ${e.message}.`
      : unreachable(e) ? 'No connection: not saved. Try again once you\'re back online (what-ifs work without one).'
      : `Couldn't save (${e.message}). Check the connection and try again.`;
  }
  draw();
}

const monthEntry = (all, m) => {
  all.months = all.months || {};
  all.months[m] = all.months[m] || {};
  return all.months[m];
};

// ── What the page calls ─────────────────────────────────────────────────────
// The pay that shows is the month the picked day is paid in: with January 31
// or March 1 picked, February's. With no day of the calendar's month picked,
// the calendar's month
function focus(m, d) {
  shown = m;
  date = d;
  month = d && d.slice(0, 7) === m ? payMonth(d) : m;
}

// The Month view is showing: its pay, for `month` and the day picked
export async function showPay(options) {
  ({ section: el, dayBox: dayEl, payData: pay, context: ctx, goTo } = options);
  focus(options.month, options.date);
  const key = `${ctx.herKey.key}|${Boolean(ctx.edit)}`;
  if (loadedFor !== key || !entries) {
    el.hidden = false;
    el.replaceChildren(h('p', { class: 'sub', text: 'Loading pay…' }));
    try {
      await loadEntries();
      loadedFor = key;
    } catch (e) {
      el.replaceChildren(h('p', { class: 'sub', text: unreachable(e) && !navigator.onLine
        ? 'No connection, and pay isn\'t kept on this phone yet: open it once with a connection.'
        : `Pay couldn't be loaded (${e.message}).` }));
      return;
    }
  }
  draw();
}

// The calendar moved to another month, or another day was picked
export function payFocus(m, d) {
  if (!el) return;
  if (editing && editing.scope === 'day' && editing.date !== d) editing = null;
  const before = month;
  focus(m, d);
  if (month !== before) oldCopy = null;      // an earlier version is for its own month only
  draw();
}

export function hidePay() {
  if (el) el.hidden = true;
  if (dayEl) dayEl.hidden = true;
  topStat();
}

// Back on screen: his newest entries (her phone sees what he typed meanwhile)
export async function reloadPay() {
  if (!ctx || !el || el.hidden || editing) return;
  try {
    await loadEntries();
    draw();
  } catch {}
}

// ── Showing it ──────────────────────────────────────────────────────────────
// (last month's what-ifs too: one running into this month brings its last
// days here, and a swap takes out the swapped trip's last days here)
function computed(m) {
  const items = monthItems(m, pay, entries, [...whatIfsFor(prevMonth(m)), ...whatIfsFor(m)]);
  const p = monthPay(m, items.filter(i => i.kind !== 'whatif' && !i.whatIf), entries);
  const any = items.some(i => i.kind === 'whatif' || i.swappedOut);
  const pw = any ? monthPay(m, items.filter(i => !i.swappedOut), entries) : null;
  return { items, p, pw };
}

// The what-ifs this month's pay has in it: its own, and last month's that
// reach into it
function whatIfsIn(items) {
  const ids = new Set(items.map(i => i.whatIfId || i.swappedBy).filter(Boolean));
  const before = whatIfsFor(prevMonth(month)).filter(w => ids.has(w.id));
  return [...before.map(w => ({ ...w, before: true })), ...whatIfsFor(month)];
}

// The month's paid straight time up with the calendar's totals (so for the
// month the calendar shows), for a quick look (Alex, Dec 16); the
// spreadsheet's credit for months before the app's
function topStat() {
  const box = document.getElementById('stat-pay-box');
  if (!box) return;
  let value = null;
  if (el && !el.hidden && entries && shown) {
    const old = (entries.history || {})[shown];
    value = shown >= trackFrom() ? computed(shown).p.straight : old && old.credit != null ? old.credit : null;
  }
  box.hidden = value == null;
  if (value != null) document.getElementById('stat-pay').textContent = hrs(value);
}

function draw() {
  if (!el) return;
  el.hidden = false;
  if (!entries) {
    el.replaceChildren(h('p', { class: 'sub', text: 'Pay isn\'t set up yet: the notifier starts it within 15 minutes.' }));
    if (dayEl) dayEl.hidden = true;
    topStat();
    return;
  }
  topStat();
  drawDay();
  el.replaceChildren(...[
    monthSection(),
    pay.days ? workStatsBox() : null,
    yearSection(),
    goalSection(),
    sickSection(),
    netSwitch(),
    canEdit() ? settingsSection() : null,
    h('p', { class: 'sub pay-status', text: status }),
  ].filter(Boolean));
}

// Does an item belong on a day? A trip on each of its days, a carried trip
// on its days this month; anything else on its own day
function covers(item, d) {
  if (item.kind === 'trip' && item.trip) return item.trip.start <= d && d <= (item.trip.end || item.trip.start);
  if (item.kind === 'carry') return item.date <= d && d <= item.trip.end;
  return item.date === d;
}

function drawDay() {
  if (!dayEl) return;
  if (!date || payMonth(date) !== month || month < trackFrom()) {
    dayEl.hidden = true;
    return;
  }
  const { items, p, pw } = computed(month);
  const here = items.filter(i => covers(i, date));
  const adding = editing && editing.scope === 'day' && editing.key === 'new' && editing.date === date;
  if (!here.length && !canEdit()) {
    dayEl.hidden = true;
    return;
  }
  dayEl.hidden = false;
  dayEl.replaceChildren(...[       // (replaceChildren would write a null out as "null")
    h('p', { class: 'day-pay-title' }, h('b', { text: 'Pay' }), here.length ? '' : h('span', { class: 'sub', text: ' · nothing on this day' })),
    here.length ? h('ul', { class: 'paylist' }, here.map(i => itemRow(i, p, pw, 'day'))) : null,
    adding ? form(editing) : null,
    // What-ifs look ahead (Alex, Dec 16): a pickup from today on, a swap only
    // for a trip that hasn't started — a past trip is edited, not swapped
    canEdit() && !adding ? h('div', { class: 'chips pay-adds' },
      date >= todayIso() ? h('button', { class: 'chip whatif-chip', type: 'button',
        onclick: () => openForm({ key: 'new', scope: 'day', kind: 'whatif', date }) }, 'What if I pick up…') : null,
      ...here.filter(i => i.kind === 'trip' && !i.orphan && !i.swappedOut && i.trip && i.trip.start > todayIso()).map(i =>
        h('button', { class: 'chip whatif-chip', type: 'button',
                      onclick: () => openForm({ key: 'new', scope: 'day', kind: 'whatif', date: i.date,      // the whole trip, its days next month too
                                                swap: i.trip.crosses ? { ...i, credit: i.whole, days: i.trip.days } : i }) }, `What if I swap ${i.label}…`)),
      h('button', { class: 'chip', type: 'button', onclick: () => openForm({ key: 'new', scope: 'day', kind: 'line', date }) }, '+ Add pay to this day')) : null,
  ].filter(Boolean));
}

function stat(value, label) {
  return h('div', {}, h('b', { text: value }), h('span', { text: label }));
}

function monthSection() {
  const units = h('div', { class: 'seg pay-units' },
    h('button', { type: 'button', 'aria-pressed': String(!decimal()), onclick: () => setUnits('hm') }, '23:05'),
    h('button', { type: 'button', 'aria-pressed': String(decimal()), onclick: () => setUnits('dec') }, '23.08'));
  const box = h('section', { class: 'pay-month' },
    h('div', { class: 'pay-head' }, h('h2', { text: `Pay · ${monthName(month)}` }), units));
  if (month < trackFrom()) {
    const old = (entries.history || {})[month];
    box.append(h('p', { class: 'sub', text: old
      ? `From your spreadsheet: ${hrs(old.credit)} credit, ${money(old.pay)} gross.`
      : `Pay is kept here from ${monthName(trackFrom())} on.` }));
    return box;
  }
  if (month.slice(5) in BID_DAYS) {       // not quite the calendar's month
    box.append(h('p', { class: 'sub pay-bid', text: `Bid month: ${payDays(month).map(shortDay).join(' – ')}` }));
  }
  if (offline && canEdit()) {
    let at = null;
    try { at = localStorage.getItem(READ_AT); } catch {}
    box.append(h('p', { class: 'sub pay-offline', text: `Offline: your entries as this phone last had them${at ? ` (${when(at)})` : ''}. `
      + 'What-ifs work; saving waits for a connection.' }));
  }
  if (hisPhone()) box.append(copiesPanel());
  const old = oldCopy && oldCopy.month === month ? oldCopy.copy : null;
  if (old) {
    box.classList.add('old');          // the whole section marked, between the two warnings
    box.append(oldWarning(old, true));
    asOf(old, () => monthBody(box));
    box.append(oldWarning(old, false));
    return box;
  }
  monthBody(box);
  return box;
}

// The month's totals, summary and each trip and what it pays
function monthBody(box) {
  const { items, p, pw } = computed(month);
  box.append(h('div', { class: 'stats' },
    stat(money(p.gross), 'Gross'),
    stat(money(nets(month, p).takeHome), `Take-home (${nets(month, p).label})`),
    stat(hrs(p.straight), 'Credit (straight)'),
    stat(money(p.perDiem), 'Per diem')));
  if (p.missing) box.append(h('p', { class: 'sub pay-warn', text: `${p.missing} still need${p.missing > 1 ? '' : 's'} credit (TRP and the like can't be estimated).` }));
  if (p.estimates) box.append(h('p', { class: 'sub', text: `${p.estimates} trip${p.estimates > 1 ? 's are' : ' is'} estimated from the calendar (est.)`
    + (canEdit() ? '; tap one to enter its real credit.' : '.') }));
  if (pw) box.append(compare(p, pw, items), summary(pw, { whatIf: true }));
  else box.append(summary(p));
  box.append(h('ul', { class: 'paylist' }, items.map(i => itemRow(i, p, pw, 'list'))));
  if (editing && editing.scope === 'list' && editing.key === 'new') box.append(form(editing));
  if (canEdit()) {
    box.append(h('div', { class: 'chips pay-adds' },
      h('button', { class: 'chip', type: 'button', onclick: () => openForm({ key: 'new', scope: 'list', kind: 'extra', date: null }) },
        '+ Add to the month (HSM/SORT…)')));
  }
}

// ── Earlier versions ────────────────────────────────────────────────────────
const when = iso => new Date(iso).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Today's pay and entries with a month put back as an earlier version had it:
// its trips and last month's running into it, his entries for them, the
// threshold it fell back on, his settings (the other months as they are now)
function overlay(copy) {
  const m = copy.month;
  const prev = prevMonth(m);
  const into = t => t.crosses && payMonth(t.end || '') >= m;
  const trips = { ...(pay.trips || {}), [m]: (copy.trips || {})[m] || [] };
  trips[prev] = [...((pay.trips || {})[prev] || []).filter(t => !into(t)), ...((copy.trips || {})[prev] || [])];
  const months = { ...(entries.months || {}), [m]: copy.entry || {} };
  const carried = Object.entries(copy.carried || {});
  if (carried.length) {
    const before = { ...(months[prev] || {}) };
    before.trips = { ...(before.trips || {}) };
    for (const [id, e] of carried) {
      if (e) before.trips[id] = e;
      else delete before.trips[id];
    }
    months[prev] = before;
  }
  if (copy.threshold && copy.threshold.from) {
    months[copy.threshold.from] = { ...(months[copy.threshold.from] || {}), threshold: copy.threshold.value };
  }
  return { pay: { ...pay, trips }, entries: { ...entries, settings: copy.settings || entries.settings, months } };
}

// fn() drawn as an earlier version had the month (today's pay.js working it out)
function asOf(copy, fn) {
  const kept = [pay, entries, frozen];
  ({ pay, entries } = overlay(copy));
  frozen = true;
  try {
    return fn();
  } finally {
    [pay, entries, frozen] = kept;
  }
}

// The big warning above and below an earlier version (his ask: "a big
// disclaimer that says that this isn't the current up-to-date version")
function oldWarning(copy, top) {
  const back = h('button', { class: 'chip', type: 'button', onclick: () => { oldCopy = null; draw(); } }, 'Back to today\'s pay');
  if (!top) return h('div', { class: 'pay-old-warning bottom' }, h('b', { text: '⚠ NOT CURRENT: an earlier version (above)' }), back);
  return h('div', { class: 'pay-old-warning', role: 'alert' },
    h('p', { class: 'old-big', text: '⚠ NOT CURRENT' }),
    h('p', { text: `This isn't your up-to-date pay. It's ${monthName(month)} as it was from ${when(copy.from)} until ${when(copy.to)}.` }),
    copy.why && copy.why.length ? h('p', { class: 'old-why', text: `What changed after: ${copy.why.join('; ')}.` }) : null,
    back);
}

async function loadCopies(m) {
  copies[m] = { loading: true };
  draw();
  try {
    let box;
    try {
      box = await readRaw(ctx.edit, `pay-copies-${m}.json`);
    } catch (e) {
      if (!unreachable(e)) throw e;
      box = await pageCopy(`pay-copies-${m}.json`);     // offline: as last read on this phone
    }
    if (box && box.kdf.salt !== ctx.hisKey.salt) throw new Error('made with an earlier code of yours');
    const opened = box ? await open(box, fromBase64(ctx.hisKey.key)) : { copies: [] };
    copies[m] = { list: (opened.copies || []).map(c => ({ ...c, month: m })) };
  } catch (e) {
    copies[m] = { error: e.message || 'not read' };
  }
  draw();
}

// His phone: the month's earlier versions, newest first, each with its pay
// at a glance and what changed after it; one tapped shows in full
function copiesPanel() {
  const c = copies[month];
  const wrap = h('div', { class: 'pay-copies' });
  if (!c) {
    wrap.append(h('button', { class: 'chip', type: 'button', onclick: () => loadCopies(month) }, '🕘 Earlier versions of this month\'s pay'));
    return wrap;
  }
  if (c.loading) {
    wrap.append(h('p', { class: 'sub', text: 'Looking for earlier versions…' }));
    return wrap;
  }
  if (c.error) {
    wrap.append(h('p', { class: 'sub pay-warn', text: `Earlier versions couldn't be read (${c.error}).` }),
      h('button', { class: 'chip', type: 'button', onclick: () => loadCopies(month) }, 'Try again'));
    return wrap;
  }
  const close = h('button', { class: 'link', type: 'button', onclick: () => { delete copies[month]; oldCopy = null; draw(); } }, 'Hide');
  wrap.append(h('p', { class: 'copies-title' }, h('b', { text: 'Earlier versions' }), ' ', close));
  if (!c.list.length) {
    wrap.append(h('p', { class: 'sub', text: `None yet: a copy is kept each time this month's pay changes (your schedule or your entries), from ${dayName(COPIES_FROM)} on.` }));
    return wrap;
  }
  const showing = oldCopy && oldCopy.month === month ? oldCopy.copy : null;
  const latest = c.list[c.list.length - 1];
  const rows = [h('li', {}, h('button', { class: `copy-row${showing ? '' : ' on'}`, type: 'button', onclick: () => { oldCopy = null; draw(); } },
    h('span', {}, h('b', { text: 'Now' }), h('small', { text: `since ${when(latest.to)}` })),
    h('span', { class: 'copy-fig', text: 'today\'s pay' })))];
  for (const copy of [...c.list].reverse()) {
    const p = asOf(copy, () => monthPay(month, monthItems(month, pay, entries), entries));
    rows.push(h('li', {}, h('button', { class: `copy-row${showing === copy ? ' on' : ''}`, type: 'button',
      onclick: () => { oldCopy = { month, copy }; draw(); el.querySelector('.pay-old-warning')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
      h('span', {}, h('b', { text: `${when(copy.from)} – ${when(copy.to)}` }),
        h('small', { text: copy.why && copy.why.length ? `Then: ${copy.why.join('; ')}` : '' })),
      h('span', { class: 'copy-fig' }, h('b', { text: hrs(p.straight) }), h('small', { text: money(p.gross) })))));
  }
  wrap.append(h('ul', { class: 'copy-list' }, rows));
  return wrap;
}

// Trapped PPE: premium credit under the threshold doesn't pay its premium
// until more credit past the threshold releases it, an hour for an hour —
// how much at each premium, what it's worth, and the credit that frees it
function trappedRows(t, row) {
  const levels = t.levels.filter(l => l.trapped);
  if (!levels.length) return [];
  const worth = levels.reduce((n, l) => n + l.worth, 0);
  const paidNow = levels.reduce((n, l) => n + l.extra, 0);
  return [
    row(`Trapped PPE: ${hrs(t.trapped)}`, paidNow > 0.005 ? `+${hrs(paidNow)}` : 'not paid', 'trapped'),
    ...levels.map(l => row(`   ${hrs(l.hours)} at ${l.premium}%: worth +${hrs(l.worth)}`, '', 'trapped sub')),
    row(`${hrs(t.trapped)} more credit releases it all (+${hrs(worth)})`, '', 'trapped sub'),
  ];
}

// The month's pay as his pay report sets it out: the threshold, premium
// eligible, total credit, the premium at each level, the total in straight
// time and its gross; the two checks; per diem; take-home
// How each check's net is worked out: what comes out of it, line by line
function taxDetails(taxed) {
  const line = (label, a, b) => h('div', { class: 'sum-row three' }, h('span', { text: label }),
    h('span', { class: 'sum-v', text: a }), h('span', { class: 'sum-v', text: b }));
  const out = (label, key) => line(label, money(-taxed.small[key]), money(-taxed.big[key]));
  const t = { ...TAX_DEFAULTS, ...((entries.settings || {}).tax || {}) };
  const when = c => `${dayName(c.paid)}${c.approximate ? ' *' : ''}`;
  return h('details', { class: 'pay-history pay-tax' },
    h('summary', { text: 'How the tax estimate is worked out' }),
    line('', 'Small', 'Big'),
    line('Paid', when(taxed.small), when(taxed.big)),
    line('Gross', money(taxed.small.gross), money(taxed.big.gross)),
    out('401(k), pre-tax', 'k401'),
    out('Benefits, pre-tax', 'pretax'),
    out('Federal', 'fed'),
    out('Social Security', 'ss'),
    out('Medicare', 'medicare'),
    out('Minnesota', 'mn'),
    t.after_tax || t.dues_pct ? out('Union dues, after tax', 'afterTax') : null,
    line('Net (before per diem)', money(taxed.small.net), money(taxed.big.net)),
    h('p', { class: 'sub', text: 'Married filing jointly, IRS Publication 15-T (2027) and Minnesota\'s 2027 withholding formula, '
      + 'counting the year to date (Social Security stops at the wage base, the 401(k) at its limit). '
      + `401(k): ${(t.k401 || []).map(r => `${r.pct}% from ${shortMonth(r.from)} ${r.from.slice(0, 4)}`).join(', ') || 'none'}. `
      + (taxed.small.approximate || taxed.big.approximate ? '* Paid in 2026: 2026 limits with the 2027 tables, roughly. ' : '')
      + 'W-4 and other settings are under Pay settings.' }));
}

// A what-if, in words
function whatIfWords(w) {
  const premium = w.premium ? ` at ${w.premium}%` : '';
  const days = w.days > 1 ? `, ${num(w.days)} days` : '';
  const words = w.replaces
    ? `Swap ${w.replacesLabel || 'the trip'}${w.replacesCredit != null ? ` (${hrs(w.replacesCredit)})` : ''} for ${hrs(w.credit)}${premium}${days}`
    : `Pick up ${hrs(w.credit)}${premium}${days} on ${dayName(w.date)}`;
  return w.before ? `${shortMonth(payMonth(w.date))}: ${words} (its days in ${shortMonth(month)})` : words;
}

// Clears the what-ifs this month shows: its own, and last month's reaching into it
function clearWhatIfs() {
  const all = savedWhatIfs();
  const before = prevMonth(month);
  const reaching = new Set(whatIfsIn(computed(month).items).filter(w => w.before).map(w => w.id));
  delete all[month];
  if (all[before]) all[before] = all[before].filter(w => !reaching.has(w.id));
  if (all[before] && !all[before].length) delete all[before];
  keepWhatIfs(all);
  editing = null;
  status = '';
  draw();
}

// With what-ifs: the pay summary as Now, What if and the change — is the
// pickup (or the swap) worth it? (Alex, Dec 16)
function compare(p, pw, items) {
  const sign = (n, show) => `${n < -1e-9 ? '−' : '+'}${show(Math.abs(n))}`;
  const line = (label, now, then, change, cls) => h('div', { class: `sum-row four${cls ? ` ${cls}` : ''}` },
    h('span', { text: label }), h('span', { class: 'sum-v', text: now }), h('span', { class: 'sum-v', text: then }),
    h('span', { class: 'sum-v change', text: change }));
  const hours = (label, a, b, cls) => line(label, hrs(a), hrs(b), sign(b - a, hrs), cls);
  const dollars = (label, a, b, cls) => line(label, money(a), money(b), sign(b - a, money), cls);
  const extraDays = pw.daysWorked - p.daysWorked;
  const gain = pw.takeHome - p.takeHome;
  return h('div', { class: 'pay-sum compare' },
    h('p', { class: 'sum-title', text: 'What if' }),
    h('ul', { class: 'whatif-list' }, whatIfsIn(items).map(w => h('li', { text: whatIfWords(w) }))),
    h('div', { class: 'sum-row four sum-head' }, h('span', {}), h('span', { class: 'sum-v', text: 'Now' }),
      h('span', { class: 'sum-v', text: 'What if' }), h('span', { class: 'sum-v', text: 'Change' })),
    hours('Total credit', p.credit, pw.credit),
    hours('PP eligible', p.ppe.premiumCredit, pw.ppe.premiumCredit),
    hours('Premium paid', p.ppe.extra, pw.ppe.extra),
    hours('Trapped PPE', p.ppe.trapped, pw.ppe.trapped, 'trapped-c'),
    p.extras || pw.extras ? hours('PPE carryover, extra pay', p.extras, pw.extras) : null,
    hours('Straight time', p.straight, pw.straight, 'total'),
    dollars('Gross', p.gross, pw.gross),
    ...(() => {
      const now = nets(month, p);
      const then = nets(month, pw, { month, small: pw.checks.small.gross, big: pw.checks.big.gross });
      return [dollars(`Small check net (${now.label})`, now.small, then.small),
              dollars(`Big check net (${now.label})`, now.big, then.big)];
    })(),
    dollars('Per diem', p.perDiem, pw.perDiem),
    (() => {
      const now = nets(month, p);
      const then = nets(month, pw, { month, small: pw.checks.small.gross, big: pw.checks.big.gross });
      return dollars(`Take-home (${now.label})`, now.takeHome, then.takeHome, 'total');
    })(),
    line('Days worked', String(p.daysWorked), String(pw.daysWorked), `${extraDays < 0 ? '−' : '+'}${Math.abs(extraDays)}`),
    extraDays > 0 ? h('p', { class: 'sub', text: `${money(gain / extraDays)} more take-home for each extra day worked.` }) : null,
    h('div', { class: 'row whatif-row' },
      h('button', { class: 'chip', type: 'button', onclick: clearWhatIfs }, 'Clear what-ifs'),
      h('span', { class: 'sub', text: 'On this phone only.' })));
}

// Each PPE carryover on its own line (its trip, all of its hours and their
// premium), then any extra pay he added, each by name — as his pay report
// lists them (Alex, Dec 17)
function extraRows(p, row) {
  const carried = p.extraList.filter(x => x.ppe);
  return [
    ...carried.map(x => row(`${hrs(x.ppe.hours)} PPE carryover at ${x.ppe.premium}% · ${x.ppe.trip}`, `+${hrs(x.credit)}`)),
    carried.length ? row(`(all of ${carried.length > 1 ? 'their' : 'its'} premium is paid in ${shortMonth(month)}, outside the threshold)`, '', 'sum-note') : null,
    ...p.extraList.filter(x => !x.ppe).map(x => row(x.label, `+${hrs(x.credit)}`)),
  ].filter(Boolean);
}

// The month's pay summary; with whatIf, the same for the month as it would be
// with his what-ifs (Alex, Dec 17: "exactly what my pay app will look like
// when the what-if becomes true"), under the Now | What if card
function summary(p, { whatIf = false } = {}) {
  const t = p.ppe;
  const row = (label, value, cls) => h('div', { class: `sum-row${cls ? ` ${cls}` : ''}` },
    h('span', {}, ...[].concat(label)), h('span', { class: 'sum-v', text: value }));
  // A month without its own threshold uses the last one set, and says whose;
  // one from his line award says so (its line value)
  const fromAward = !t.thresholdFrom && ((entries.months || {})[month] || {}).threshold_from === 'award';
  const threshold = [t.threshold == null ? 'Threshold (not set)'
    : `Threshold${t.thresholdFrom ? ` (using ${shortMonth(t.thresholdFrom)}'s)` : fromAward ? ' (line value)' : ''}`];
  if (canEdit() && !whatIf) {
    threshold.push(' ', h('button', { class: 'link', type: 'button', onclick: () => openForm({ key: 'threshold', scope: 'list' }) },
      t.threshold == null || t.thresholdFrom ? `Set ${shortMonth(month)}'s` : 'Change'));
  }
  const box = h('div', { class: `pay-sum${whatIf ? ' pay-whatif-sum' : ''}` },
    h('p', { class: 'sum-title', text: whatIf ? 'Pay summary if the what-if happens' : 'Pay summary' }),
    row(threshold, t.threshold == null ? '–' : hrs(t.threshold)),
    row('PP eligible', hrs(t.premiumCredit)),
    row('Total credit', hrs(p.credit)),
    p.carryIn ? row(`incl. ${hrs(p.carryIn)} carried in from ${shortMonth(prevMonth(month))} (straight time)`, '', 'sum-note') : null,
    ...t.levels.filter(l => !l.trapped).map(l => row(`${hrs(l.hours)} premium at ${l.premium}%`, `+${hrs(l.extra)}`)),
    ...trappedRows(t, row),
    ...extraRows(p, row),
    row('Total pay in straight time', hrs(p.straight), 'total'),
    row(`× $${num(p.rate)}/hr`, money(p.gross), 'gross'));
  if (editing && editing.key === 'threshold' && !whatIf) box.append(form(editing));
  // Each check's net: his blunt 58%, or taxes worked out (the switch at the bottom)
  const n = whatIf ? nets(month, p, { month, small: p.checks.small.gross, big: p.checks.big.gross }) : nets(month, p);
  const three = (label, a, b, cls) => h('div', { class: `sum-row three${cls ? ` ${cls}` : ''}` }, h('span', { text: label }),
    h('span', { class: 'sum-v', text: a }), h('span', { class: 'sum-v', text: b }));
  const checks = h('div', { class: 'pay-sum' },
    three('', 'Gross', `Net (${n.label})`, 'sum-head'),
    three(`Small check · ${hrs(p.checks.small.hours)}`, money(p.checks.small.gross), money(n.small)),
    three(`Big check · ${hrs(p.checks.big.hours)}`, money(p.checks.big.gross), money(n.big)),
    h('p', { class: 'sub', text: 'The big check\'s net has the per diem in it (it isn\'t taxed).' }),
    n.taxed ? taxDetails(n.taxed) : null);
  const rest = h('div', { class: 'pay-sum' },
    row('Per diem (not taxed)', money(p.perDiem)),
    row('Days worked (not TRP or unused reserve)', String(p.daysWorked)),
    row(n.taxed ? 'Take-home, taxes worked out + per diem' : `Take-home at ${n.label} + per diem`, money(n.takeHome), 'total'),
    row('After monthly expenses', money(n.takeHome - ((entries.settings || {}).expenses ?? 0))),
    row('Yearly pace', money(p.yearPace)),
    p.perDay == null ? null : row('Credit per day flown', hrs(p.perDay)));
  // (the what-if's per diem, days and take-home are on the card above)
  return h('div', {}, box, checks, whatIf ? null : rest);
}

function itemRow(item, p, pw, where) {
  const trip = item.trip || {};
  const title = h('span', { class: 'pay-what' }, h('b', { text: item.label }),
    trip.allday && trip.name ? h('span', { class: 'sub', text: trip.name }) : null,
    item.kind === 'whatif' || item.whatIf ? h('span', { class: 'tag', text: 'what if' }) : null,
    item.carried ? h('span', { class: 'tag', text: `from ${shortMonth(item.entryMonth)}` }) : null,
    item.swappedOut ? h('span', { class: 'tag warn', text: 'swapped out (what if)' }) : null,
    item.kind === 'extra' && !item.auto ? h('span', { class: 'tag', text: 'extra pay' }) : null,
    item.kind === 'carry' ? h('span', { class: 'tag', text: `from ${shortMonth(item.entryMonth)}` }) : null,
    item.orphan ? h('span', { class: 'tag warn', text: 'not on the calendar now' }) : null,
    trip.kept ? h('span', { class: 'tag', text: 'off the calendar now, still paid' }) : null,
    trip.deadhead ? h('span', { class: 'tag', text: 'deadhead' }) : null);
  let sub = '';
  if (item.kind === 'trip' && trip.when) {
    sub = `${trip.when}${trip.days > 1 ? ` · ${trip.days} days` : ''}${trip.route ? ` · ${trip.route}` : ''}`;
    if (trip.crosses) sub += ` · ${trip.days_here} of ${trip.days} days paid in ${shortMonth(month)}`;
    if (where === 'day' && trip.start !== date) sub += ` · pay counted ${dayName(trip.start)}`;
  } else if (item.kind === 'carry' || item.carried) {
    sub = `Its last ${item.days > 1 ? `${item.days} days` : 'day'}, at straight time (premium paid in ${shortMonth(item.entryMonth)})`;
  } else if (item.kind === 'whatif' && item.carry > 0) {
    sub = `${item.days} of ${item.total} days paid in ${shortMonth(month)} · ${hrs(item.whole)} in all`;
  } else if (item.auto) {
    sub = `All of its premium: ${hrs(item.ppe.hours)} at ${item.ppe.premium}%, paid in ${shortMonth(month)}`;
  } else if (where === 'list' && item.date) {
    sub = dayName(item.date);
  } else if (item.days) {
    sub = `${num(item.days)} days`;
  }
  const earned = (item.kind === 'whatif' || item.whatIf ? (pw || {}).itemPay || {} : p.itemPay)[item.id];
  // The credit big at the right edge, where it's quick to check against his
  // pay app (Alex, Dec 16); premium, per diem and what it pays under it
  const has = item.entered || item.estimated;
  const details = has ? [item.entered ? null : frozen && item.est && item.est.how ? `est. (${item.est.how})` : 'est.', item.premium ? `${item.premium}%` : null,
    item.perDiem ? `${money(item.perDiem)} pd` : null, earned != null ? `pays ${money(earned)}` : null].filter(Boolean).join(' · ') : '';
  const figure = has
    ? [h('b', { class: 'fig-h', text: `${item.entered ? '' : '~'}${hrs(item.credit)}` }), details ? h('small', { text: details }) : null]
    : [h('span', { text: canEdit() ? 'Enter credit' : 'No credit yet' })];
  // (a what-if carried in from last month is changed there)
  const editable = canEdit() && !item.auto && !item.carried;
  const row = h(editable ? 'button' : 'div', {
    class: `pay-row${item.entered ? '' : item.estimated ? ' est' : ' empty'}${item.kind === 'whatif' || item.whatIf ? ' whatif' : ''}`,
    type: editable ? 'button' : null,
    onclick: editable ? () => edit(item, where) : null },
  h('span', { class: 'pay-left' }, title, sub ? h('small', { text: sub }) : null),
  h('span', { class: `pay-fig${item.entered ? '' : item.estimated ? ' muted' : canEdit() ? ' todo' : ' muted'}` }, ...figure));
  const li = h('li', {}, row);
  if (editing && editing.key === item.id && editing.scope === where) li.append(form(editing));
  return li;
}

// A tap on an item: in the day's pay, its form opens there; in the month's
// list, the calendar goes to its day and the form opens in the day's pay
function edit(item, where) {
  const day = item.kind === 'trip' && item.trip ? item.trip.start : item.date;
  if (where === 'list' && day && goTo) {
    editing = { key: item.id, scope: 'day', kind: item.kind, item, date: day };
    status = '';
    goTo(day);
    return;
  }
  openForm({ key: item.id, scope: where, kind: item.kind, item, date: where === 'day' ? date : day });
}

function setUnits(which) {
  try {
    localStorage.setItem(UNITS, which);
  } catch {}
  draw();
}

function openForm(what) {
  editing = what;
  status = '';
  draw();
  const first = (what.scope === 'day' ? dayEl : el).querySelector('.pay-form input');
  if (first) first.focus();
}

// ── The forms ───────────────────────────────────────────────────────────────
function field(label, name, value, hint, mode = 'decimal') {
  return h('label', { class: 'pay-field' }, h('span', { text: label }),
    h('input', { name, value: value ?? '', placeholder: hint || '', inputmode: mode, autocomplete: 'off' }));
}

// An hours field. In H:MM (the default) the number pad, the colon put in as
// he types (2305 -> 23:05; Alex's choice, Dec 16: no converting to decimals);
// in decimals, the decimal pad
function hoursField(label, name, value) {
  const dec = decimal();
  const input = h('input', { name, value: value ?? '', placeholder: dec ? '23.08' : '23:05',
                             inputmode: dec ? 'decimal' : 'numeric', autocomplete: 'off' });
  if (!dec) input.addEventListener('input', () => { input.value = withColon(input.value); });
  return h('label', { class: 'pay-field' }, h('span', { text: label }), input);
}

function premiumPicker(value) {
  const box = h('div', { class: 'pay-field' }, h('span', { text: 'Premium' }));
  const chips = h('div', { class: 'chips' });
  const other = h('input', { name: 'premium_other', inputmode: 'numeric', placeholder: 'Other %', class: 'pay-other',
                             value: value && !PREMIUMS.includes(value) ? value : '' });
  let picked = value || null;
  const paint = () => chips.querySelectorAll('button').forEach(b =>
    b.setAttribute('aria-pressed', String(String(picked || '') === b.dataset.v)));
  for (const v of [null, ...PREMIUMS]) {
    chips.append(h('button', { type: 'button', class: 'chip', 'data-v': v == null ? '' : String(v),
      onclick: () => { picked = v; other.value = ''; paint(); } }, v == null ? 'None' : `${v}%`));
  }
  other.addEventListener('input', () => { picked = Number(other.value) || null; paint(); });
  chips.append(other);
  box.append(chips);
  box.value = () => picked;
  paint();
  return box;
}

function form(what) {
  const f = h('form', { class: 'pay-form', autocomplete: 'off' });
  const errors = h('p', { class: 'wrong', hidden: true });
  const close = () => { editing = null; draw(); };
  const buttons = extra => h('div', { class: 'row' },
    h('button', { class: 'go', type: 'submit' }, what.kind === 'whatif' ? 'Keep on this phone' : 'Save'),
    extra || null,
    h('button', { class: 'chip', type: 'button', onclick: close }, 'Cancel'));
  const fail = text => { errors.textContent = text; errors.hidden = false; };
  const read = name => f.elements[name] ? f.elements[name].value.trim() : '';
  const hours = (name, label, required) => {
    const v = parseHours(read(name));
    if (Number.isNaN(v) || (required && v == null)) {
      throw new Error(`${label}: hours like ${decimal() ? '23.08' : '23:05 (minutes 00–59)'}`);
    }
    return v;
  };
  const amount = (name, label) => {
    const t = read(name).replace(/[$,]/g, '');
    if (!t) return null;
    if (!/^-?\d*\.?\d+$/.test(t)) throw new Error(`${label}: a number`);
    return Number(t);
  };

  if (what.key === 'threshold') {
    const t = thresholdFor(entries, month);
    f.append(hoursField(`PPE threshold for ${monthName(month)}`, 'threshold', t.from || t.value == null ? '' : hrs(t.value)), errors, buttons());
    f.onsubmit = e => {
      e.preventDefault();
      try {
        const v = hours('threshold', 'Threshold', true);
        save(all => {                    // his own now, not the award's line value
          const e = monthEntry(all, month);
          e.threshold = Math.round(v * 100) / 100;
          delete e.threshold_from;
        });
      } catch (err) { fail(err.message); }
    };
    return f;
  }

  if (what.kind === 'whatif') return whatIfForm(what);
  const item = what.item || {};
  const isTrip = what.kind === 'trip' || what.kind === 'carry';
  const e = isTrip ? item.e || {} : {};
  const premium = premiumPicker(isTrip ? e.premium : item.premium);
  if (!isTrip) {
    f.append(field('What', 'label', (item.line || {}).label || '',
                   what.kind === 'whatif' ? 'M0123 pickup?' : 'TRP, VCN, sick, HSM/SORT, delay…', 'text'));
  }
  if (what.kind === 'line' || what.kind === 'extra') {
    const kinds = h('div', { class: 'seg pay-kind' });
    let kind = what.kind;
    const paintKinds = () => kinds.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === kind)));
    kinds.append(
      h('button', { type: 'button', 'data-k': 'line', onclick: () => { kind = 'line'; paintKinds(); } }, 'Credit'),
      h('button', { type: 'button', 'data-k': 'extra', onclick: () => { kind = 'extra'; paintKinds(); } }, 'Extra pay (after premium)'));
    paintKinds();
    f.append(kinds);
    f.kind = () => kind;
  }
  const trip = item.trip || {};
  const est = isTrip && !item.entered ? item.est : null;
  f.append(hoursField(isTrip ? `${trip.trip || item.label} credit (whole trip)` : 'Credit', 'credit',
                      isTrip ? (e.credit != null ? hrs(e.credit) : est ? hrs(est.credit) : '') : item.entered ? hrs(item.credit) : ''));
  if (est) {
    f.append(h('p', { class: 'sub', text: est.block == null ? `Estimated: ${hrs(est.credit)} (${est.how}). Save to keep it, or type the real credit.`
      : `Estimated: ${hrs(est.credit)}, the most of block time ${hrs(est.block)}, ${hrs(est.minimum)} at the daily minimum, `
        + `and time away ÷ 3.5 ${hrs(est.tafb)}. Save to keep it, or type the real credit.` }));
  }
  f.append(premium);
  f.append(field('Per diem ($)', 'per_diem', isTrip ? e.per_diem || '' : item.perDiem || '', '0'));
  if (!isTrip) f.append(field('Days', 'days', item.days ?? '', 'for credit per day'));
  if (isTrip && trip.crosses) {
    const from = shortMonth(payMonth(trip.start));
    const into = shortMonth(nextMonth(payMonth(trip.start)));
    f.append(h('p', { class: 'sub', text: `Runs into ${into}: ${trip.days_here} of ${trip.days} days are paid in ${from}, the rest in ${into} `
      + `at straight time; any premium is all paid in ${from}, as PPE carryover.` }));
  }
  f.append(errors);
  const removable = what.key !== 'new' && (!isTrip || item.entered);
  f.append(buttons(removable ? h('button', { class: 'chip', type: 'button', onclick: () => remove(what) }, isTrip ? 'Clear' : 'Delete') : null));
  f.onsubmit = ev => {
    ev.preventDefault();
    try {
      const credit = hours('credit', 'Credit', true);
      const entry = { credit: Math.round(credit * 10000) / 10000 };
      const pct = premium.value();
      if (pct) entry.premium = pct;
      const pd = amount('per_diem', 'Per diem');
      if (pd) entry.per_diem = pd;
      if (!isTrip) {
        const days = amount('days', 'Days');
        if (days != null) entry.days = days;
      }
      if (what.kind === 'whatif') {
        const all = savedWhatIfs();
        const list = (all[month] || []).filter(w => w.id !== what.key);
        list.push({ ...entry, id: what.key === 'new' ? `w${Date.now()}` : what.key, label: read('label') || 'What if',
                    date: what.key === 'new' ? what.date : (item.line || {}).date || null });
        all[month] = list;
        keepWhatIfs(all);
        editing = null;
        status = 'What-if kept on this phone (not saved to the page).';
        draw();
        return;
      }
      if (isTrip) {
        if (trip.allday) Object.assign(entry, { allday: true, name: trip.name || '', days: trip.days || 1, end: trip.end || trip.start });
        save(all => { const m = monthEntry(all, item.entryMonth); m.trips = m.trips || {}; m.trips[item.entryId] = entry; });
        return;
      }
      const line = { ...entry, id: what.key === 'new' ? `l${Date.now()}` : what.key, label: read('label') || 'Line',
                     kind: f.kind ? f.kind() : 'line', date: what.key === 'new' ? what.date : (item.line || {}).date || null };
      save(all => {
        const m = monthEntry(all, month);
        m.lines = (m.lines || []).filter(l => l.id !== line.id);
        m.lines.push(line);
      });
    } catch (err) { fail(err.message); }
  };
  return f;
}

// A what-if: no name, the credit box first (the number pad), premium, per
// diem and days if he likes; Calculate shows the summary with it (Dec 16)
function whatIfForm(what) {
  const old = what.item ? what.item.line : null;
  const swap = what.swap || (old && old.replaces ? { id: old.replaces, label: old.replacesLabel, credit: old.replacesCredit, days: old.replacesDays } : null);
  const f = h('form', { class: 'pay-form whatif-form', autocomplete: 'off' });
  const errors = h('p', { class: 'wrong', hidden: true });
  f.append(h('p', { class: 'sum-title', text: swap
    ? `What if you swapped ${swap.label}${swap.credit != null ? ` (${hrs(swap.credit)})` : ''} for…`
    : `What if you picked up a trip on ${dayName(what.date || (old && old.date))}…` }));
  f.append(hoursField('Credit', 'credit', old ? hrs(old.credit) : ''));
  const premium = premiumPicker(old ? old.premium : null);
  f.append(premium);
  f.append(field('Per diem ($, optional)', 'per_diem', old && old.per_diem ? old.per_diem : '', '0'));
  f.append(field('Days (optional)', 'days', old && old.days != null ? old.days : '', swap ? String(swap.days || 1) : '1'));
  const end = payDays(month)[1];
  if ((what.date || (old && old.date) || '') >= addDays(end, -7)) {
    f.append(h('p', { class: 'sub', text: `Days past ${shortDay(end)} are paid in ${shortMonth(nextMonth(month))} at straight time; `
      + `all of the premium is paid in ${shortMonth(month)}, as PPE carryover.` }));
  }
  f.append(errors, h('div', { class: 'row' },
    h('button', { class: 'go', type: 'submit' }, 'Calculate'),
    old ? h('button', { class: 'chip', type: 'button', onclick: () => remove(what) }, 'Delete') : null,
    h('button', { class: 'chip', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancel')));
  f.onsubmit = ev => {
    ev.preventDefault();
    const credit = parseHours(f.elements.credit.value);
    if (credit == null || Number.isNaN(credit)) {
      errors.textContent = `Credit: hours like ${decimal() ? '23.08' : '23:05'}`;
      errors.hidden = false;
      return;
    }
    const num = name => { const v = Number(f.elements[name].value.replace(/[$,\s]/g, '')); return f.elements[name].value.trim() && !Number.isNaN(v) ? v : null; };
    const w = { id: old ? old.id : `w${Date.now()}`, date: what.date || (old && old.date), credit: Math.round(credit * 10000) / 10000,
                label: swap ? `What if: swap ${swap.label}` : 'What if: pickup' };
    if (premium.value()) w.premium = premium.value();
    if (num('per_diem')) w.per_diem = num('per_diem');
    const days = num('days') ?? (swap ? swap.days || 1 : null);
    if (days != null) w.days = days;
    if (swap) Object.assign(w, { replaces: swap.id, replacesLabel: swap.label, replacesCredit: swap.credit, replacesDays: swap.days });
    const all = savedWhatIfs();
    all[month] = [...(all[month] || []).filter(x => x.id !== w.id), w];
    keepWhatIfs(all);
    editing = null;
    status = '';
    draw();
    const card = el.querySelector('.pay-sum.compare');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return f;
}

function remove(what) {
  if (what.kind === 'whatif') {
    const all = savedWhatIfs();
    all[month] = (all[month] || []).filter(w => w.id !== what.key);
    keepWhatIfs(all);
    editing = null;
    draw();
    return;
  }
  const item = what.item || {};
  save(all => {
    if (what.kind === 'trip' || what.kind === 'carry') delete (monthEntry(all, item.entryMonth).trips || {})[item.entryId];
    else {
      const m = monthEntry(all, month);
      m.lines = (m.lines || []).filter(l => l.id !== what.key);
    }
  }, what.kind === 'trip' || what.kind === 'carry' ? 'Cleared' : 'Deleted');
}

// ── The year ────────────────────────────────────────────────────────────────
function years() {
  const all = new Set([Number(thisMonth().slice(0, 4)), Number(month.slice(0, 4)),
                       ...Object.keys(pay.trips || {}).map(m => Number(m.slice(0, 4))),
                       ...Object.keys(entries.history || {}).map(m => Number(m.slice(0, 4)))]);
  return [...all].sort();
}

function yearSection() {
  const list = years();
  if (!year || !list.includes(year)) year = Number(month.slice(0, 4));
  const at = list.indexOf(year);
  const rows = yearRows(year, pay, entries);
  const t = yearTotals(year, rows, entries);
  const table = h('table', { class: 'pay-year' },
    h('thead', {}, h('tr', {}, ['', 'Credit', 'Gross', 'Nights', 'TAFH'].map(x => h('th', { text: x })))),
    h('tbody', {}, rows.map(r => {
      const tr = h('tr', { class: `${r.tracked ? 'tracked' : ''}${r.month === month ? ' here' : ''}` },
        h('td', { text: shortMonth(r.month) }),
        h('td', { text: r.credit == null ? '' : hrs(r.credit) }),
        h('td', { text: r.pay == null ? '' : money(r.pay) }),
        h('td', { text: r.nights ?? '' }),
        h('td', { text: r.tafh == null ? '' : hrs(r.tafh) }));
      const first = `${r.month}-01`;          // (March 1 is February's pay)
      if (r.tracked && goTo) tr.addEventListener('click', () => goTo(payMonth(first) === r.month ? first : addDays(first, 1)));
      else if (!r.tracked && canEdit()) tr.addEventListener('click', () => openForm({ key: `history:${r.month}`, scope: 'list', month: r.month }));
      return tr;
    })),
    h('tfoot', {}, h('tr', {}, h('td', { text: 'Avg' }), h('td', { text: t.creditAvg == null ? '' : hrs(t.creditAvg) }),
      h('td', { text: money(t.months ? t.pay / t.months : null) }),
      h('td', { text: num(t.nightsAvg, 1) }), h('td', { text: t.tafhAvg == null ? '' : hrs(t.tafhAvg) }))));
  const box = h('section', { class: 'pay-yearbox' },
    h('div', { class: 'cal-head' },
      h('button', { class: 'step', type: 'button', 'aria-label': 'Year before', disabled: at <= 0,
                    onclick: () => { year = list[at - 1]; draw(); } }, '‹'),
      h('h2', { text: `${year}` }),
      h('button', { class: 'step', type: 'button', 'aria-label': 'Year after', disabled: at >= list.length - 1,
                    onclick: () => { year = list[at + 1]; draw(); } }, '›')),
    h('div', { class: 'stats' },
      stat(money(t.pay), `Gross (${t.months} mo)`),
      stat(money(t.totalComp), `With ${Math.round(((entries.settings || {}).retirement ?? 0.15) * 100)}% + per diem`),
      stat(t.perDiem == null ? '–' : money(t.perDiem), 'Per diem'),
      stat(money(t.bonus), 'Bonus check (est.)')),
    h('div', { class: 'stats' },
      stat(hrs(t.credit), 'Credit'),
      stat(t.daysOff ? String(t.daysOff) : '–', 'Days off'),
      stat(String(t.nights || '–'), 'Nights away'),
      stat(t.tafh == null ? '–' : hrs(t.tafh), 'Time away')),
    h('div', { class: 'pay-scroll' }, table),
    h('p', { class: 'sub', text: canEdit() ? 'Tap a month to open it (earlier months, from your spreadsheet: to correct them).'
                                            : 'Tap a month to open it.' }));
  if (editing && String(editing.key).startsWith('history:') && Number(editing.month.slice(0, 4)) === year) {
    box.append(historyForm(editing.month));
  }
  return box;
}

// Work stats, year to date or the last 365 days (a switch; Alex, Dec 16):
// days worked, and per month days worked, nights away and time away
function workStatsBox() {
  let span = 'ytd';
  try { span = localStorage.getItem(SPAN) === '12' ? '12' : 'ytd'; } catch {}
  const now = new Date();
  const w = workStats(pay, span, new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
  const pick = which => () => { try { localStorage.setItem(SPAN, which); } catch {} draw(); };
  const [y, mo, d] = w.end.split('-').map(Number);
  const through = new Date(y, mo, 0).getDate() === d                  // a month's last day
    ? `the end of ${new Date(y, mo - 1, 15).toLocaleDateString('en-US', { month: 'long' })}` : dayName(w.end);
  return h('section', { class: 'pay-work' },
    h('div', { class: 'pay-head' }, h('h2', { text: 'Work stats' }),
      h('div', { class: 'seg pay-units' },
        h('button', { type: 'button', 'aria-pressed': String(span === 'ytd'), onclick: pick('ytd') }, 'Year to date'),
        h('button', { type: 'button', 'aria-pressed': String(span === '12'), onclick: pick('12') }, 'Last 12 months'))),
    h('div', { class: 'stats' },
      stat(String(w.worked), 'Days worked'),
      stat(num(w.perMonth.worked, 1), 'Days worked / month'),
      stat(num(w.perMonth.nights, 1), 'Nights away / month'),
      stat(hhmm(w.perMonth.tafh), 'Time away / month')),
    h('p', { class: 'sub', text: `${dayName(w.start)}, ${w.start.slice(0, 4)} – ${through} (as far as AIMS has your schedule), `
      + 'from your calendar. Days worked: trips (layover days too), '
      + 'sim and ground school, not TRP or reserve sitting. A night away: on a trip at 3 AM. Time away: door to door, '
      + 'with the deviations and times home you mark on the schedule.' }),
    w.start < '2026-12-01' ? h('p', { class: 'sub pay-warn-soft', text: 'Before December 2026, trips count as scheduled: deviations home '
      + 'weren\'t marked then, so nights and time away may run a little high (about 3 nights in 2026, by your estimate). '
      + 'From December on they follow your marks.' }) : null);
}

function historyForm(m) {
  const now = (entries.history || {})[m] || {};
  const f = h('form', { class: 'pay-form', autocomplete: 'off' },
    h('p', {}, h('b', { text: `${monthName(m)} (from your spreadsheet)` })),
    hoursField('Credit (straight time)', 'credit', now.credit != null ? hrs(now.credit) : ''),
    field('Gross pay ($)', 'pay', now.pay ?? '', 'credit × rate if blank'),
    field('Days off', 'days_off', now.days_off ?? '', ''),
    field('Nights away', 'nights', now.nights ?? '', ''),
    field('Per diem ($)', 'per_diem', now.per_diem ?? '', ''));
  const errors = h('p', { class: 'wrong', hidden: true });
  f.append(errors, h('div', { class: 'row' }, h('button', { class: 'go', type: 'submit' }, 'Save'),
    h('button', { class: 'chip', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancel')));
  f.onsubmit = e => {
    e.preventDefault();
    const row = {};
    for (const name of ['credit', 'pay', 'days_off', 'nights', 'per_diem']) {
      const t = f.elements[name].value.trim().replace(/[$,]/g, '');
      if (!t) continue;
      const v = name === 'credit' ? parseHours(t) : Number(t);
      if (Number.isNaN(v)) { errors.textContent = `${name.replace('_', ' ')}: a number`; errors.hidden = false; return; }
      row[name] = v;
    }
    save(all => { all.history = all.history || {}; all.history[m] = { ...(all.history[m] || {}), ...row }; });
  };
  return f;
}

// ── Goal, sick calls, settings ──────────────────────────────────────────────
function goalSection() {
  const goal = Number((entries.goals || {})[String(year)]) || null;
  const now = thisMonth();
  const nowYear = Number(now.slice(0, 4));
  const from = year === nowYear ? now : year < nowYear ? `${year + 1}-01` : `${year}-01`;
  const plan = goalPlan(year, goal, yearRows(year, pay, entries), entries, from);
  const box = h('section', {}, h('h2', { text: `${year} goal` }));
  if (plan) {
    const left = plan.remaining <= 0 ? 'Goal reached.'
      : !plan.monthsLeft ? `Short by ${hrs(plan.remaining)} hours.`
      : `Left: ${hrs(plan.remaining)} — ${hrs(plan.perMonth)} a month over the ${plan.monthsLeft} month${plan.monthsLeft > 1 ? 's' : ''} left.`;
    box.append(h('p', { class: 'pay-line' },
      `${money(plan.goal)} (with the ${Math.round(((entries.settings || {}).retirement ?? 0.15) * 100)}%) takes `
      + `${hrs(plan.needed)} credit hours at $${num(plan.rate)}/hr. In so far: ${hrs(plan.credited)}. ${left}`));
  } else {
    box.append(h('p', { class: 'sub', text: 'No goal set for this year.' }));
  }
  if (canEdit()) {
    if (editing && editing.key === 'goal') {
      const f = h('form', { class: 'pay-form', autocomplete: 'off' }, field(`Goal for ${year} ($)`, 'goal', goal || '', '500000'),
        h('div', { class: 'row' }, h('button', { class: 'go', type: 'submit' }, 'Save'),
          h('button', { class: 'chip', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancel')));
      f.onsubmit = e => {
        e.preventDefault();
        const v = Number(f.elements.goal.value.replace(/[$,\s]/g, ''));
        save(all => { all.goals = all.goals || {}; if (v) all.goals[String(year)] = v; else delete all.goals[String(year)]; });
      };
      box.append(f);
    } else {
      box.append(h('button', { class: 'link', type: 'button', onclick: () => openForm({ key: 'goal', scope: 'list' }) },
        goal ? 'Change the goal' : 'Set a goal'));
    }
  }
  return box;
}

// Sick calls (Alex, Dec 16): how many times he's called in sick over the
// rolling 12 months — calls, not days or credit (a SICK day's credit counts
// in its month's pay). They come from AIMS's SICK days (pay.json's 'sick':
// each run of days one call); his spreadsheet's list fills in what the
// calendar doesn't have. The note is how he got sick. Newest first; the
// whole history opens below.
function sickCalls() {
  const notes = entries.sick_notes || {};
  const manual = (entries.sick || []).map((x, i) => ({ ...x, i, month: x.date ? x.date.slice(0, 7) : x.month }));
  const used = new Set();
  const calls = (pay.sick || []).map(c => {
    const m = manual.find(x => !used.has(x.i) && (x.date ? x.date === c.start : x.month === c.start.slice(0, 7)));
    if (m) used.add(m.i);
    return { ...c, key: c.start, month: c.start.slice(0, 7), note: notes[c.start] ?? (m ? m.note : ''), calendar: true };
  });
  for (const x of manual) {
    if (used.has(x.i)) continue;
    calls.push({ key: `manual:${x.i}`, start: x.date || null, month: x.month, days: null, times: x.times || 1,
                 note: x.note || '', manual: x });
  }
  return calls.sort((a, b) => (b.start || `${b.month}-99`).localeCompare(a.start || `${a.month}-99`));
}

function sickSection() {
  const calls = sickCalls();
  const today = new Date();
  const cutoff = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate() + 1);
  const cut = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;
  const recent = calls.filter(c => c.start ? c.start >= cut : c.month >= cut.slice(0, 7));
  const count = list => list.reduce((n, c) => n + (c.times || 1), 0);
  const when = c => {
    if (!c.start) return `${monthName(c.month, 'short')} (spreadsheet only)`;
    const first = dayName(c.start);
    const year = c.start.slice(0, 4);
    return c.end && c.end !== c.start ? `${first} – ${dayName(c.end)}, ${year} (${c.days} days)` : `${first}, ${year}`;
  };
  const line = c => {
    const li = h('li', {});
    const text = h('span', {}, h('b', { text: when(c) }), c.times > 1 ? ` ×${c.times}` : '', c.note ? ` — ${c.note}` : '');
    if (canEdit()) {
      li.append(h('button', { class: 'link sick-edit', type: 'button', onclick: () => openForm({ key: `sick:${c.key}`, scope: 'list', call: c }) }, text));
    } else {
      li.append(text);
    }
    if (editing && editing.key === `sick:${c.key}`) li.append(sickForm(c));
    return li;
  };
  const box = h('section', {},
    h('h2', { text: `Sick calls: ${count(recent)} in the last 12 months` }),
    recent.length ? h('ul', { class: 'pay-sick' }, recent.map(line))
                  : h('p', { class: 'sub', text: 'None in the last 12 months.' }));
  const older = calls.filter(c => !recent.includes(c));
  if (older.length) {
    const years = [...new Set(older.map(c => c.month.slice(0, 4)))];
    box.append(h('details', { class: 'pay-history sick-history', open: editing && String(editing.key).startsWith('sick:') && older.some(c => editing.key === `sick:${c.key}`) },
      h('summary', { text: `Earlier sick calls (${count(older)}, back to ${older[older.length - 1].month.slice(0, 4)})` }),
      ...years.map(y => {
        const mine = older.filter(c => c.month.startsWith(y));
        return h('div', {}, h('p', { class: 'sick-year' }, h('b', { text: `${y}: ${count(mine)}` })), h('ul', { class: 'pay-sick' }, mine.map(line)));
      })));
  }
  if (canEdit()) {
    if (editing && editing.key === 'sick:new') {
      box.append(sickForm(null));
    } else {
      box.append(h('p', { class: 'sub', text: 'They come from your calendar\'s SICK days. Tap one to say how you got sick.' }),
        h('button', { class: 'link', type: 'button', onclick: () => openForm({ key: 'sick:new', scope: 'list' }) }, '+ Add one the calendar doesn\'t have'));
    }
  }
  return box;
}

// A sick call's note (how he got sick); for a new one, its day too
function sickForm(call) {
  const f = h('form', { class: 'pay-form', autocomplete: 'off' });
  if (!call) f.append(h('label', { class: 'pay-field' }, h('span', { text: 'Day' }), h('input', { name: 'date', type: 'date' })));
  f.append(field('How you got sick', 'note', call ? call.note : '', 'e.g. State fair food', 'text'));
  const del = call && call.manual ? h('button', { class: 'chip', type: 'button', onclick: () =>
    save(x => { x.sick = (x.sick || []).filter((_, j) => j !== call.manual.i); }, 'Deleted') }, 'Delete') : null;
  f.append(h('div', { class: 'row' }, h('button', { class: 'go', type: 'submit' }, 'Save'), del,
    h('button', { class: 'chip', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancel')));
  f.onsubmit = e => {
    e.preventDefault();
    const note = f.elements.note.value.trim();
    if (!call) {
      const day = f.elements.date.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
      save(x => { x.sick = [...(x.sick || []), { date: day, month: day.slice(0, 7), times: 1, note }]; }, 'Added');
    } else if (call.calendar) {
      save(x => { x.sick_notes = { ...(x.sick_notes || {}), [call.start]: note }; });
    } else {
      save(x => { x.sick = (x.sick || []).map((y, j) => j === call.manual.i ? { ...y, note } : y); });
    }
  };
  return f;
}

// Net pay: his blunt % or taxes worked out — a switch like the hours' (Dec 16)
function netSwitch() {
  const pick = which => () => { try { localStorage.setItem(NET, which); } catch {} draw(); };
  return h('div', { class: 'pay-head net-switch' }, h('span', { class: 'sub', text: 'Net pay' }),
    h('div', { class: 'seg pay-units' },
      h('button', { type: 'button', 'aria-pressed': String(!taxMode()), onclick: pick('58') }, `${bluntPct()}%`),
      h('button', { type: 'button', 'aria-pressed': String(taxMode()), onclick: pick('tax') }, 'Taxes')));
}

function settingsSection() {
  const s = entries.settings || {};
  const tax = { ...TAX_DEFAULTS, ...(s.tax || {}) };
  const pct = v => v == null ? '' : String(Math.round(v * 1000) / 10);
  const f = h('form', { class: 'pay-form', autocomplete: 'off' },
    h('p', { class: 'sub', text: `Pay rate now: $${num(rateFor(s, month))}/hr. Rates (the month each starts: rate), one a line:` }),
    h('textarea', { name: 'rates', rows: 3 }, (s.rates || []).map(r => `${r.from}: ${r.rate}`).join('\n')),
    field('Take-home, of gross (%) — the quick estimate', 'take_home', pct(s.take_home ?? 0.58)),
    field('Hours in the 22nd\'s check', 'advance_hours', s.advance_hours),
    field('Monthly expenses ($)', 'expenses', s.expenses),
    field('Retirement on top (%)', 'retirement', pct(s.retirement)),
    field('Bonus check on pay above ($)', 'bonus_over', s.bonus_over),
    field('Trapped PPE paid at (%) — 100: not until released', 'trapped_rate', s.trapped_rate ?? 100),
    h('p', { class: 'sub', text: 'Credit estimates (until you type the real credit):' }),
    hoursField('Minimum a day', 'min_day', hrs(s.min_day ?? ESTIMATE.min_day)),
    field('Time away from base divided by', 'tafb_divisor', s.tafb_divisor ?? ESTIMATE.tafb_divisor),
    hoursField('A reserve day pays', 'reserve_day', hrs(s.reserve_day ?? ESTIMATE.reserve_day)),
    field('Deadheads count at (%)', 'deadhead_pct', s.deadhead_pct ?? ESTIMATE.deadhead_pct),
    field('First month worked out here (YYYY-MM)', 'track_from', s.track_from, '', 'text'),
    h('p', { class: 'sub', text: 'Taxes (married filing jointly):' }),
    h('label', { class: 'pay-field' }, h('span', { text: 'W-4 Step 2 box checked (two jobs)' }),
      h('input', { name: 'tax_step2', type: 'checkbox', checked: Boolean(tax.step2) })),
    field('W-4 Step 3: dependents and other credits ($ a year)', 'tax_step3', tax.step3 || ''),
    field('W-4 Step 4(a): other income ($ a year)', 'tax_step4a', tax.step4a || ''),
    field('W-4 Step 4(b): deductions ($ a year)', 'tax_step4b', tax.step4b || ''),
    field('W-4 Step 4(c): extra withholding ($ a check)', 'tax_step4c', tax.step4c || ''),
    field('W-4MN allowances', 'tax_mn_allowances', tax.mn_allowances || 0),
    field('Pre-tax benefits ($ a check: health, dental, HSA…)', 'tax_pretax', tax.pretax ?? 600),
    field('Union dues, after tax (% of gross: ALPA 1.95)', 'tax_dues_pct', tax.dues_pct || ''),
    field('Other after-tax deductions ($ a check)', 'tax_after_tax', tax.after_tax || ''),
    h('p', { class: 'sub', text: '401(k) pre-tax % (the month it starts: %), one a line:' }),
    h('textarea', { name: 'tax_k401', rows: 2 }, (tax.k401 || []).map(r => `${r.from}: ${r.pct}`).join('\n')));
  const errors = h('p', { class: 'wrong', hidden: true });
  f.append(errors, h('button', { class: 'go', type: 'submit' }, 'Save settings'));
  f.onsubmit = e => {
    e.preventDefault();
    try {
      const rates = f.elements.rates.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
        const m = /^(\d{4}-\d{2})\s*[:=]\s*\$?([\d.]+)$/.exec(l);
        if (!m) throw new Error(`Rates: "${l}" — write it like 2027-03: 270.12`);
        return { from: m[1], rate: Number(m[2]) };
      });
      const n = name => {
        const v = Number(f.elements[name].value.replace(/[$,%\s]/g, ''));
        if (Number.isNaN(v)) throw new Error(`${name.replace(/_/g, ' ')}: a number`);
        return v;
      };
      const hoursOf = name => {
        const v = parseHours(f.elements[name].value);
        if (v == null || Number.isNaN(v)) throw new Error(`${name.replace(/_/g, ' ')}: hours, like 5:00`);
        return v;
      };
      const tf = f.elements.track_from.value.trim();
      if (!/^\d{4}-\d{2}$/.test(tf)) throw new Error('First month: like 2026-12');
      const k401 = f.elements.tax_k401.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => {
        const m = /^(\d{4}-\d{2})\s*[:=]\s*([\d.]+)\s*%?$/.exec(l);
        if (!m) throw new Error(`401(k): "${l}" — write it like 2027-01: 30`);
        return { from: m[1], pct: Number(m[2]) };
      });
      const money0 = name => { const t = f.elements[name].value.replace(/[$,\s]/g, ''); const v = t ? Number(t) : 0;
        if (Number.isNaN(v)) throw new Error(`${name.replace('tax_', '').replace(/_/g, ' ')}: a number`); return v; };
      const taxNext = { step2: f.elements.tax_step2.checked, step3: money0('tax_step3'), step4a: money0('tax_step4a'),
                        step4b: money0('tax_step4b'), step4c: money0('tax_step4c'), mn_allowances: money0('tax_mn_allowances'),
                        pretax: money0('tax_pretax'), after_tax: money0('tax_after_tax'), dues_pct: money0('tax_dues_pct'), k401 };
      const next = { ...s, rates, take_home: n('take_home') / 100, tax: taxNext,
                     advance_hours: n('advance_hours'), expenses: n('expenses'), retirement: n('retirement') / 100,
                     bonus_over: n('bonus_over'), trapped_rate: n('trapped_rate'), track_from: tf,
                     min_day: hoursOf('min_day'), tafb_divisor: n('tafb_divisor'), reserve_day: hoursOf('reserve_day'),
                     deadhead_pct: n('deadhead_pct') };
      save(all => { all.settings = next; }, 'Settings saved');
    } catch (err) {
      errors.textContent = err.message;
      errors.hidden = false;
    }
  };
  return h('details', { class: 'pay-settings' }, h('summary', { text: 'Pay settings' }), f);
}
