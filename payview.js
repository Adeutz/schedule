// The Pay tab: a month's pay (its trips from the calendar, with what Alex
// typed for each), the year month by month, his goal, sick calls and
// settings. Both of them see it; only his phone changes it — his entries go
// straight to the page's repo (pay-entries.json) with the token only his
// view holds, encrypted with her key like everything else here. What-ifs
// (a trip he's thinking of picking up) stay on his phone.
import { fromBase64, open, seal } from './crypto.js';
import {
  PREMIUMS, parseHours, hhmm, money, nextMonth, prevMonth, monthItems, monthPay, yearRows, yearTotals,
  goalPlan, rateFor, thresholdFor,
} from './pay.js';

const WHAT_IFS = 'pay-what-ifs';        // {month: [what-if, ...]}, on his phone only
let el = null;                          // the tab's section
let pay = null;                         // pay.json opened
let entries = null;                     // pay-entries.json opened
let ctx = null;                         // {herKey: {salt, key}, kdf, edit: {repo, token, file, committer} | null}
let month = null;                       // '2026-12'
let year = null;                        // 2026
let editing = null;                     // what the form is open for
let status = '';                        // 'Saving…', 'Saved', or what went wrong
let loadedFor = null;

const today = () => {
  const d = new Date();
  return { month: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, year: d.getFullYear() };
};
const monthName = (m, style = 'long') => new Date(`${m}-15T12:00`).toLocaleDateString('en-US', { month: style, year: 'numeric' });
const shortMonth = m => new Date(`${m}-15T12:00`).toLocaleDateString('en-US', { month: 'short' });
// 1650 -> '1650', 83.20 -> '83.2', 5.00 -> '5' (zeros dropped after the point only)
const num = (n, digits = 2) => n == null ? '–'
  : Number(n).toFixed(digits).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const canEdit = () => Boolean(ctx && ctx.edit);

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

function savedWhatIfs() {
  try {
    return JSON.parse(localStorage.getItem(WHAT_IFS)) || {};
  } catch {
    return {};
  }
}
function keepWhatIfs(all) {
  try {
    localStorage.setItem(WHAT_IFS, JSON.stringify(all));
  } catch {}
}
const whatIfsFor = m => canEdit() ? savedWhatIfs()[m] || [] : [];

// ── Reading and saving his entries ──────────────────────────────────────────
const api = () => `https://api.github.com/repos/${ctx.edit.repo}/contents/${ctx.edit.file}`;
const headers = () => ({ Authorization: `Bearer ${ctx.edit.token}`, Accept: 'application/vnd.github+json',
                         'X-GitHub-Api-Version': '2022-11-28' });

// The entries file as it is now: {box, sha} (his phone asks GitHub itself:
// the page's copy can be a minute behind; hers reads the page's)
async function fetchEntries() {
  if (canEdit()) {
    const response = await fetch(api(), { headers: headers(), cache: 'no-store' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub said ${response.status}`);
    const body = await response.json();
    return { box: JSON.parse(atob(body.content.replace(/\s/g, ''))), sha: body.sha };
  }
  const response = await fetch(`pay-entries.json?t=${Date.now()}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return { box: await response.json(), sha: null };
}

async function loadEntries() {
  const got = await fetchEntries();
  entries = got ? await open(got.box, fromBase64(ctx.herKey.key)) : null;
}

// A change to his entries: made to the newest copy, then saved; tried again
// once if the file changed meanwhile
async function save(change, what = 'Saved') {
  if (!canEdit()) return;
  status = 'Saving…';
  draw();
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const got = await fetchEntries();
      const fresh = got ? await open(got.box, fromBase64(ctx.herKey.key)) : entries;
      change(fresh);
      const box = await seal(fresh, fromBase64(ctx.herKey.key), (got && got.box.kdf) || ctx.kdf);
      const body = { message: 'Update', content: btoa(JSON.stringify(box)), committer: ctx.edit.committer };
      if (got) body.sha = got.sha;
      const response = await fetch(api(), { method: 'PUT', headers: headers(), body: JSON.stringify(body) });
      if ((response.status === 409 || response.status === 422) && attempt === 0) continue;
      if (response.status === 401 || response.status === 403) {
        throw new Error(`GitHub refused the pay token (${response.status}): it may have run out. Make a new one `
          + "and put it in config.json as 'schedule_page_pay_token'");
      }
      if (!response.ok) throw new Error(`GitHub said ${response.status}`);
      entries = fresh;
      status = what;
      editing = null;
      draw();
      return;
    } catch (e) {
      status = e.message.startsWith('GitHub refused') ? `Couldn't save. ${e.message}.`
        : `Couldn't save (${e.message}). Check the connection and try again.`;
      draw();
      return;
    }
  }
}

const monthEntry = (all, m) => {
  all.months = all.months || {};
  all.months[m] = all.months[m] || {};
  return all.months[m];
};

// ── Showing it ──────────────────────────────────────────────────────────────
// Called by the page with pay.json opened and what it needs to read and save
export async function showPay(section, payData, context) {
  el = section;
  pay = payData;
  ctx = context;
  if (!month) ({ month, year } = today());
  const key = `${context.herKey.key}|${Boolean(context.edit)}`;
  if (loadedFor !== key || !entries) {
    el.replaceChildren(h('p', { class: 'sub', text: 'Loading pay…' }));
    try {
      await loadEntries();
      loadedFor = key;
    } catch (e) {
      el.replaceChildren(h('p', { class: 'sub', text: `Pay couldn't be loaded (${e.message}).` }));
      return;
    }
  }
  draw();
}

// Back on screen: his newest entries (her phone sees what he typed meanwhile)
export async function reloadPay() {
  if (!ctx || !el || editing) return;
  try {
    await loadEntries();
    draw();
  } catch {}
}

function months() {
  const all = new Set([...Object.keys(pay.trips || {}), ...Object.keys(pay.stats || {}),
                       ...Object.keys((entries && entries.months) || {}), today().month]);
  const from = ((entries && entries.settings) || {}).track_from;
  return [...all].filter(m => !from || m >= from).sort();
}

function draw() {
  if (!el) return;
  if (!entries) {
    el.replaceChildren(h('p', { class: 'sub', text: 'Pay isn\'t set up yet: the notifier starts it within 15 minutes.' }));
    return;
  }
  const list = months();
  if (!list.includes(month)) month = list.includes(today().month) ? today().month : list[list.length - 1];
  el.replaceChildren(...[
    monthSection(list),
    yearSection(),
    goalSection(),
    sickSection(),
    canEdit() ? settingsSection() : null,
    h('p', { class: 'sub pay-status', text: status || (canEdit() ? 'Tap a trip to enter its credit.' : '') }),
  ].filter(Boolean));
}

function stat(value, label) {
  return h('div', {}, h('b', { text: value }), h('span', { text: label }));
}

function monthSection(list) {
  const at = list.indexOf(month);
  const whatIfs = whatIfsFor(month);
  const items = monthItems(month, pay, entries, whatIfs);
  const real = items.filter(i => i.kind !== 'whatif');
  const p = monthPay(month, real, entries);
  const withWhatIfs = whatIfs.length ? monthPay(month, items, entries) : null;
  const stats = (pay.stats || {})[month] || {};
  const box = h('section', { class: 'pay-month' },
    h('div', { class: 'cal-head' },
      h('button', { class: 'step', type: 'button', 'aria-label': 'Month before', disabled: at <= 0,
                    onclick: () => { month = list[at - 1]; editing = null; draw(); } }, '‹'),
      h('h2', { text: monthName(month) }),
      h('button', { class: 'step', type: 'button', 'aria-label': 'Month after', disabled: at >= list.length - 1,
                    onclick: () => { month = list[at + 1]; editing = null; draw(); } }, '›')),
    h('div', { class: 'stats' },
      stat(money(p.gross), 'Gross'),
      stat(money(p.takeHome), 'Take-home (est.)'),
      stat(hhmm(p.straight), 'Credit (straight)'),
      stat(money(p.perDiem), 'Per diem')),
    h('div', { class: 'stats' },
      stat(stats.tafh || '–', 'Time away (TAFH)'),
      stat(stats.nights == null ? '–' : String(stats.nights), 'Nights away'),
      stat(stats.days_off == null ? '–' : String(stats.days_off), 'Days off'),
      stat(p.perDay == null ? '–' : num(p.perDay), 'Credit per day')),
  );
  if (withWhatIfs) {
    box.append(h('p', { class: 'note pay-whatif-sum' },
      h('b', { text: 'With your what-ifs: ' }),
      `${money(withWhatIfs.gross)} gross (+${money(withWhatIfs.gross - p.gross)}), `
      + `${money(withWhatIfs.takeHome)} take-home, ${hhmm(withWhatIfs.straight)} credit.`));
  }
  if (p.missing) box.append(h('p', { class: 'sub pay-warn', text: `${p.missing} trip${p.missing > 1 ? 's' : ''} still need${p.missing > 1 ? '' : 's'} credit.` }));
  box.append(ppeLine(p), checksLine(p));
  box.append(h('ul', { class: 'paylist' }, items.map(item => itemRow(item))));
  if (editing && editing.where === 'new') box.append(form(editing));
  if (canEdit()) {
    box.append(h('div', { class: 'chips pay-adds' },
      h('button', { class: 'chip', type: 'button', onclick: () => openForm({ where: 'new', kind: 'line' }) }, '+ Add a line'),
      h('button', { class: 'chip', type: 'button', onclick: () => openForm({ where: 'new', kind: 'whatif' }) }, '+ What if…')));
  }
  return box;
}

function ppeLine(p) {
  const t = p.ppe;
  const words = t.threshold == null
    ? 'PPE threshold not set'
    : `PPE threshold ${num(t.threshold)}${t.thresholdFrom ? ` (from ${shortMonth(t.thresholdFrom)})` : ''}`;
  const detail = t.premiumCredit
    ? ` · premium paid on ${hhmm(t.payable)} of ${hhmm(t.premiumCredit)}`
      + (t.trapped ? ` (${hhmm(t.trapped)} trapped)` : '') + ` · +${hhmm(t.extra)} premium`
    : ' · no premium trips';
  const line = h('p', { class: 'sub pay-line' }, words + detail);
  if (canEdit()) {
    line.append(' ', h('button', { class: 'link', type: 'button', onclick: () => openForm({ where: 'threshold' }) },
      t.threshold == null || t.thresholdFrom ? 'Set it' : 'Change'));
  }
  const out = h('div', {}, line);
  if (editing && editing.where === 'threshold') out.append(form(editing));
  return out;
}

function checksLine(p) {
  const after = nextMonth(month);
  return h('p', { class: 'sub pay-line' },
    `Paychecks: ${shortMonth(month)} 22 ${money(p.checks.advance.net)} · ${shortMonth(after)} 7 ${money(p.checks.rest.net)}`
    + ` (est.) · rate $${num(p.rate)}/hr · ${money(p.yearPace)}/yr pace · ${money(p.afterExpenses)} after expenses`);
}

function itemRow(item) {
  const trip = item.trip || {};
  const title = h('span', { class: 'pay-what' }, h('b', { text: item.label }),
    item.kind === 'whatif' ? h('span', { class: 'tag', text: 'what if' }) : null,
    item.kind === 'extra' ? h('span', { class: 'tag', text: 'extra pay' }) : null,
    item.orphan ? h('span', { class: 'tag warn', text: 'not on the calendar now' }) : null,
    trip.deadhead ? h('span', { class: 'tag', text: 'deadhead' }) : null);
  const sub = item.kind === 'trip' && trip.when
    ? `${trip.when} · ${trip.days} day${trip.days > 1 ? 's' : ''}${trip.route ? ` · ${trip.route}` : ''}`
    : item.kind === 'carry' ? 'The part flown this month' : item.days ? `${num(item.days)} days` : '';
  const figures = item.entered
    ? [`${hhmm(item.credit)} cr`, item.premium ? `${item.premium}%` : null, item.perDiem ? `${money(item.perDiem)} pd` : null,
       item.carry ? `${hhmm(item.carry)} next month` : null].filter(Boolean).join(' · ')
    : canEdit() ? 'Enter credit' : 'No credit yet';
  const editable = canEdit() && item.kind !== 'carry';
  const row = h(editable ? 'button' : 'div', {
    class: `pay-row${item.entered ? '' : ' empty'}${item.kind === 'whatif' ? ' whatif' : ''}`,
    type: editable ? 'button' : null,
    onclick: editable ? () => openForm({ where: item.id, kind: item.kind, item }) : null },
  h('span', { class: 'pay-left' }, title, sub ? h('small', { text: sub }) : null),
  h('span', { class: `pay-fig${item.entered ? '' : canEdit() ? ' todo' : ' muted'}`, text: figures }));
  const li = h('li', {}, row);
  if (editing && editing.where === item.id) li.append(form(editing));
  return li;
}

function openForm(what) {
  editing = what;
  status = '';
  draw();
  const first = el.querySelector('.pay-form input');
  if (first) first.focus();
}

// ── The forms ───────────────────────────────────────────────────────────────
function field(label, name, value, hint, mode = 'decimal') {
  return h('label', { class: 'pay-field' }, h('span', { text: label }),
    h('input', { name, value: value ?? '', placeholder: hint || '', inputmode: mode, autocomplete: 'off' }));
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
  const buttons = (extra) => h('div', { class: 'row' },
    h('button', { class: 'go', type: 'submit' }, what.kind === 'whatif' ? 'Keep on this phone' : 'Save'),
    extra || null,
    h('button', { class: 'chip', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancel'));
  const fail = text => { errors.textContent = text; errors.hidden = false; };
  const read = name => f.elements[name] ? f.elements[name].value.trim() : '';
  const hours = (name, label, required) => {
    const v = parseHours(read(name));
    if (Number.isNaN(v) || (required && v == null)) throw new Error(`${label}: a number of hours, like 23.08 or 23:05`);
    return v;
  };
  const amount = (name, label) => {
    const t = read(name).replace(/[$,]/g, '');
    if (!t) return null;
    if (!/^-?\d*\.?\d+$/.test(t)) throw new Error(`${label}: a number`);
    return Number(t);
  };

  if (what.where === 'threshold') {
    const t = thresholdFor(entries, month);
    f.append(field(`PPE threshold for ${monthName(month)}`, 'threshold', t.from ? '' : t.value, num(t.value)), errors, buttons());
    f.onsubmit = e => {
      e.preventDefault();
      try {
        const v = hours('threshold', 'Threshold', true);
        save(all => { monthEntry(all, month).threshold = Math.round(v * 100) / 100; });
      } catch (err) { fail(err.message); }
    };
    return f;
  }

  const item = what.item || {};
  const premium = premiumPicker(item.premium);
  const labelled = what.kind !== 'trip';
  if (labelled) f.append(field('What', 'label', item.label === 'Line' ? '' : (item.line || {}).label || '',
                               what.kind === 'whatif' ? 'M0123 pickup?' : 'VCN, sick, HSM/SORT, delay…', 'text'));
  if (what.kind === 'line' || what.kind === 'extra') {
    const kinds = h('div', { class: 'seg pay-kind' });
    let kind = what.kind === 'extra' ? 'extra' : 'line';
    const paintKinds = () => kinds.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === kind)));
    kinds.append(
      h('button', { type: 'button', 'data-k': 'line', onclick: () => { kind = 'line'; paintKinds(); } }, 'Credit'),
      h('button', { type: 'button', 'data-k': 'extra', onclick: () => { kind = 'extra'; paintKinds(); } }, 'Extra pay (after premium)'));
    paintKinds();
    f.append(kinds);
    f.kind = () => kind;
  }
  f.append(field('Credit (hours)', 'credit', item.whole ?? (item.entered ? hhmm(item.credit) : ''), '23.08 or 23:05'));
  f.append(premium);
  f.append(field('Per diem ($)', 'per_diem', item.perDiem || '', '0'));
  f.append(field('Days', 'days', item.days ?? '', 'for credit per day'));
  if (what.kind === 'trip' && ((item.trip || {}).crosses || item.carry)) {
    f.append(field(`Of that, flown in ${monthName(nextMonth(month), 'short')} (hours)`, 'carry', item.carry ? hhmm(item.carry) : '', 'counted next month'));
  }
  f.append(errors);
  const removable = what.where !== 'new' && (what.kind !== 'trip' || item.entered);
  f.append(buttons(removable ? h('button', { class: 'chip', type: 'button', onclick: () => remove(what) },
    what.kind === 'trip' ? 'Clear' : 'Delete') : null));
  f.onsubmit = e => {
    e.preventDefault();
    try {
      const credit = hours('credit', 'Credit', true);
      const entry = { credit: Math.round(credit * 10000) / 10000 };
      const pct = premium.value();
      if (pct) entry.premium = pct;
      const pd = amount('per_diem', 'Per diem');
      if (pd) entry.per_diem = pd;
      const days = amount('days', 'Days');
      if (days != null) entry.days = days;
      if (f.elements.carry) {
        const carry = hours('carry', 'Flown next month', false);
        if (carry) {
          if (carry > credit) throw new Error('The part flown next month is more than the whole trip');
          entry.carry = Math.round(carry * 10000) / 10000;
        }
      }
      if (what.kind === 'whatif') {
        const all = savedWhatIfs();
        const list = (all[month] || []).filter(w => w.id !== what.where);
        list.push({ ...entry, id: what.where === 'new' ? `w${Date.now()}` : what.where, label: read('label') || 'What if' });
        all[month] = list;
        keepWhatIfs(all);
        editing = null;
        status = 'What-if kept on this phone (not saved to the page).';
        draw();
        return;
      }
      if (what.kind === 'trip') {
        save(all => { const m = monthEntry(all, month); m.trips = m.trips || {}; m.trips[what.where] = entry; });
        return;
      }
      const line = { ...entry, id: what.where === 'new' ? `l${Date.now()}` : what.where, label: read('label') || 'Line', kind: f.kind() };
      save(all => {
        const m = monthEntry(all, month);
        m.lines = (m.lines || []).filter(l => l.id !== line.id);
        m.lines.push(line);
      });
    } catch (err) { fail(err.message); }
  };
  return f;
}

function remove(what) {
  if (what.kind === 'whatif') {
    const all = savedWhatIfs();
    all[month] = (all[month] || []).filter(w => w.id !== what.where);
    keepWhatIfs(all);
    editing = null;
    draw();
    return;
  }
  save(all => {
    const m = monthEntry(all, month);
    if (what.kind === 'trip') delete (m.trips || {})[what.where];
    else m.lines = (m.lines || []).filter(l => l.id !== what.where);
  }, what.kind === 'trip' ? 'Cleared' : 'Deleted');
}

// ── The year ────────────────────────────────────────────────────────────────
function years() {
  const all = new Set([today().year, ...months().map(m => Number(m.slice(0, 4))),
                       ...Object.keys(entries.history || {}).map(m => Number(m.slice(0, 4)))]);
  return [...all].sort();
}

function yearSection() {
  const list = years();
  if (!list.includes(year)) year = today().year;
  const at = list.indexOf(year);
  const rows = yearRows(year, pay, entries);
  const t = yearTotals(year, rows, entries);
  const table = h('table', { class: 'pay-year' },
    h('thead', {}, h('tr', {}, ['', 'Credit', 'Gross', 'Off', 'Nights', 'TAFH'].map(x => h('th', { text: x })))),
    h('tbody', {}, rows.map(r => {
      const tr = h('tr', { class: `${r.tracked ? 'tracked' : ''}${r.month === month ? ' here' : ''}` },
        h('td', { text: shortMonth(r.month) }),
        h('td', { text: r.credit == null ? '' : num(r.credit, 1) }),
        h('td', { text: r.pay == null ? '' : money(r.pay) }),
        h('td', { text: r.daysOff ?? (r.daysWorked != null ? `${r.daysWorked}w` : '') }),
        h('td', { text: r.nights ?? '' }),
        h('td', { text: r.tafh == null ? '' : hhmm(r.tafh) }));
      if (r.tracked) tr.addEventListener('click', () => { month = r.month; editing = null; draw(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
      else if (canEdit()) tr.addEventListener('click', () => { editing = { where: `history:${r.month}`, month: r.month }; draw(); });
      return tr;
    })),
    h('tfoot', {}, h('tr', {}, h('td', { text: 'Avg' }), h('td', { text: num(t.creditAvg, 1) }),
      h('td', { text: money(t.months ? t.pay / t.months : null) }), h('td', { text: num(t.daysOffAvg, 1) }),
      h('td', { text: num(t.nightsAvg, 1) }), h('td', { text: t.tafhAvg == null ? '' : hhmm(t.tafhAvg) }))));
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
      stat(num(t.credit, 0), 'Credit'),
      stat(String(t.daysOff || '–'), 'Days off'),
      stat(String(t.nights || '–'), 'Nights away'),
      stat(t.tafh == null ? '–' : hhmm(t.tafh), 'Time away')),
    h('div', { class: 'pay-scroll' }, table),
    h('p', { class: 'sub', text: canEdit() ? 'Tap a month to open it (earlier months, from your spreadsheet: to correct them).'
                                            : 'Tap a month to open it.' }));
  if (editing && String(editing.where).startsWith('history:') && Number(editing.month.slice(0, 4)) === year) {
    box.append(historyForm(editing.month));
  }
  return box;
}

function historyForm(m) {
  const now = (entries.history || {})[m] || {};
  const f = h('form', { class: 'pay-form', autocomplete: 'off' },
    h('p', {}, h('b', { text: `${monthName(m)} (from your spreadsheet)` })),
    field('Credit (straight hours)', 'credit', now.credit ?? '', ''),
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
  const now = today();
  const from = year === now.year ? now.month : year < now.year ? `${year + 1}-01` : `${year}-01`;
  const plan = goalPlan(year, goal, yearRows(year, pay, entries), entries, from);
  const box = h('section', {}, h('h2', { text: `${year} goal` }));
  if (plan) {
    const left = plan.remaining <= 0 ? 'Goal reached.'
      : !plan.monthsLeft ? `Short by ${num(plan.remaining, 0)} hours.`
      : `Left: ${num(plan.remaining, 0)} — ${num(plan.perMonth, 1)} a month over the ${plan.monthsLeft} month${plan.monthsLeft > 1 ? 's' : ''} left.`;
    box.append(h('p', { class: 'pay-line' },
      `${money(plan.goal)} (with the ${Math.round(((entries.settings || {}).retirement ?? 0.15) * 100)}%) takes `
      + `${num(plan.needed, 0)} credit hours at $${num(plan.rate)}/hr. In so far: ${num(plan.credited, 0)}. ${left}`));
  } else {
    box.append(h('p', { class: 'sub', text: 'No goal set for this year.' }));
  }
  if (canEdit()) {
    if (editing && editing.where === 'goal') {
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
      box.append(h('button', { class: 'link', type: 'button', onclick: () => openForm({ where: 'goal' }) }, goal ? 'Change the goal' : 'Set a goal'));
    }
  }
  return box;
}

function sickSection() {
  const all = entries.sick || [];
  const mine = all.map((s, i) => ({ ...s, i })).filter(s => s.month.startsWith(String(year)));
  const box = h('section', {}, h('h2', { text: `Sick calls in ${year}: ${mine.reduce((n, s) => n + (s.times || 1), 0)}` }));
  box.append(h('ul', { class: 'pay-sick' }, mine.map(s => h('li', {},
    `${shortMonth(s.month)}${s.times > 1 ? ` (×${s.times})` : ''}${s.note ? ` — ${s.note}` : ''}`,
    canEdit() ? h('button', { class: 'link', type: 'button', 'aria-label': 'Delete',
      onclick: () => save(x => { x.sick = (x.sick || []).filter((_, j) => j !== s.i); }, 'Deleted') }, ' ×') : null))));
  if (canEdit()) {
    if (editing && editing.where === 'sick') {
      const f = h('form', { class: 'pay-form', autocomplete: 'off' },
        h('label', { class: 'pay-field' }, h('span', { text: 'Month' }), h('input', { name: 'month', type: 'month', value: today().month })),
        field('Note', 'note', '', 'why (optional)', 'text'),
        h('div', { class: 'row' }, h('button', { class: 'go', type: 'submit' }, 'Add'),
          h('button', { class: 'chip', type: 'button', onclick: () => { editing = null; draw(); } }, 'Cancel')));
      f.onsubmit = e => {
        e.preventDefault();
        const m = f.elements.month.value;
        if (!/^\d{4}-\d{2}$/.test(m)) return;
        save(x => { x.sick = [...(x.sick || []), { month: m, times: 1, note: f.elements.note.value.trim() }]; }, 'Added');
      };
      box.append(f);
    } else {
      box.append(h('button', { class: 'link', type: 'button', onclick: () => openForm({ where: 'sick' }) }, '+ Add a sick call'));
    }
  }
  return box;
}

function settingsSection() {
  const s = entries.settings || {};
  const pct = v => v == null ? '' : String(Math.round(v * 1000) / 10);
  const f = h('form', { class: 'pay-form', autocomplete: 'off' },
    h('p', { class: 'sub', text: `Pay rate now: $${num(rateFor(s, month))}/hr. Rates (month it starts: rate), one a line:` }),
    h('textarea', { name: 'rates', rows: 3 }, (s.rates || []).map(r => `${r.from}: ${r.rate}`).join('\n')),
    field('Take-home, of gross (%)', 'take_home', pct(s.take_home)),
    field('Each paycheck\'s take-home (%)', 'check_take_home', pct(s.check_take_home)),
    field('Hours in the 22nd\'s check', 'advance_hours', s.advance_hours),
    field('Monthly expenses ($)', 'expenses', s.expenses),
    field('Retirement on top (%)', 'retirement', pct(s.retirement)),
    field('Bonus check on pay above ($)', 'bonus_over', s.bonus_over),
    field('Trapped premium paid at (%)', 'trapped_rate', s.trapped_rate),
    field('First month worked out here (YYYY-MM)', 'track_from', s.track_from, '', 'text'));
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
      const tf = f.elements.track_from.value.trim();
      if (!/^\d{4}-\d{2}$/.test(tf)) throw new Error('First month: like 2026-12');
      const next = { ...s, rates, take_home: n('take_home') / 100, check_take_home: n('check_take_home') / 100,
                     advance_hours: n('advance_hours'), expenses: n('expenses'), retirement: n('retirement') / 100,
                     bonus_over: n('bonus_over'), trapped_rate: n('trapped_rate'), track_from: tf };
      save(all => { all.settings = next; }, 'Settings saved');
    } catch (err) {
      errors.textContent = err.message;
      errors.hidden = false;
    }
  };
  return h('details', { class: 'pay-settings' }, h('summary', { text: 'Settings' }), f);
}
