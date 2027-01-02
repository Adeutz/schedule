// The schedule page: unlocked once with the code, then always the latest
// schedule — looked for again each time the page is opened.
//
// Her code opens data.json: what she was last sent. His own code opens
// draft.json: the draft waiting for him (her code can't open it), with
// buttons that answer it. With the page's token (his view's 'pay'), an
// answer goes straight to the page's repo (replies.json, encrypted with his
// code) and the notifier acts on it within minutes, no email (his choice,
// Dec 16); without it, the buttons write the reply in Mail as before. It
// also holds her key, so his phone shows her page too.
//
// Pay (pay.json, with her key: both see it) is in the Month view: the day
// picked shows what it pays, and the month's pay comes below it — see
// payview.js.
import { words, fromBase64, toBase64, keyFor, open, seal } from './crypto.js';
import { update, readRaw } from './github.js';
import { dayAt, isoDate, firstPick, monthDays, monthsOf } from './days.js';
import { mailto, dayButtons } from './reply.js';
import { showPay, payFocus, hidePay, reloadPay } from './payview.js';
import { readAward } from './award.js';
import { payDays } from './pay.js';

const KEY = 'schedule-key';             // {salt, key}: her code's key, on this phone only
const HIS_KEY = 'schedule-draft-key';   // {salt, key}: his code's key, on his phone only
const VIEW = 'schedule-view';           // 'weeks' or 'month': how this phone last looked
const TRY_AT = 6;                       // digits typed: try the code without waiting for Open
const $ = id => document.getElementById(id);
let box = null;                 // data.json as last fetched, still encrypted
let draftBox = null;             // draft.json, on his phone
let payBox = null;               // pay.json as last fetched (none until pay is set up)
let payData = null;              // pay.json opened
let shown = null;               // the files on screen (their ivs), so they're drawn once
let her = null;                 // data.json opened
let mine = null;                // draft.json opened: {wife, to, her_key, draft}
let seeing = 'draft';           // on his phone: 'draft' or 'hers'
let trying = false;
let days = [];                  // each day in detail, and where it is on the picture
let boxes = [];
let picked = null;              // the day whose details are showing
let data = null;                // what's on screen
let doneFor;                    // the draft his last reply answered (null: none waited)
let newsTimer = null;           // after an answer from the page: looking for what it made
let view = 'weeks';             // the picture of the weeks, or the month view
let month = null;               // '2026-12': the month the month view shows
let comingDays = new Set();     // days his changes on their way touch (outlined)
let pastMonths = null;            // history.json opened: the months before the schedule's
let historyTried = false;       // looked for (once, the first time he goes back past them)

// The months gone by, from history.json (her key: both phones open it) —
// fetched only when the Month view goes back past the schedule's first month
async function loadHistory() {
  if (historyTried) return;
  historyTried = true;
  try {
    pastMonths = await opened(await fetchFile('history.json'), KEY);
  } catch {
    pastMonths = null;
  }
}

// Those months folded into what's on screen (the schedule's own days win)
function addHistory(d) {
  if (!pastMonths || !d || !d.cells || d.withHistory) return;
  const first = (d.days && d.days.length && d.days[0].date) || '9999-12-31';
  d.cells = { ...pastMonths.cells, ...d.cells };
  d.totals = { ...(pastMonths.totals || {}), ...(d.totals || {}) };
  d.days = [...(pastMonths.days || []).filter(day => day.date < first), ...(d.days || [])];
  d.withHistory = true;
}

function saved(name) {
  try {
    return JSON.parse(localStorage.getItem(name));
  } catch {
    return null;
  }
}

function keep(name, value) {
  try {
    localStorage.setItem(name, JSON.stringify(value));
  } catch {}
}

function forget(name) {
  try {
    localStorage.removeItem(name);
  } catch {}
}

function screen(name) {
  for (const id of ['loading', 'lock', 'view', 'trouble']) $(id).hidden = id !== name;
}

// One of the page's files; null when it isn't there (draft.json before his code is set)
async function fetchFile(name) {
  // His phone, once open: straight from GitHub (the page's copy lags a minute
  // or two behind what the notifier just put up); the page's copy if that fails
  if (mine && mine.pay) {
    try {
      return await readRaw(mine.pay, name);
    } catch {}
  }
  const response = await fetch(`${name}?t=${Date.now()}`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function ago(iso) {
  const days = Math.round((startOfDay(new Date()) - startOfDay(new Date(iso))) / 864e5);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

// Everything on screen, from what's been opened
function render() {
  const draft = mine && mine.draft;
  const drafting = Boolean(draft && draft.page && seeing === 'draft');
  data = drafting ? draft.page : her;
  addHistory(data);                     // the months gone by, once he's gone back to them
  $('mine').hidden = !mine;
  if (mine) minePanel(draft, drafting);
  if (!data) {
    // His phone with no page of hers to show yet, and no draft drawn
    $('title').textContent = 'Schedule';
    for (const id of ['span', 'updated-line', 'note', 'views', 'frame', 'tools', 'cal', 'day', 'weeks', 'legend'])
      $(id).hidden = true;
    screen('view');
    return;
  }
  for (const id of ['updated-line', 'zoom']) $(id).hidden = false;
  // Weeks (the picture), or the month view when this schedule has one (with pay)
  const monthly = Boolean(data.cells) && view === 'month';
  $('views').hidden = !data.cells;
  $('view-weeks').setAttribute('aria-pressed', String(!monthly));
  $('view-month').setAttribute('aria-pressed', String(monthly));
  for (const id of ['span', 'frame', 'tools', 'weeks']) $(id).hidden = monthly;
  $('cal').hidden = !monthly;
  document.title = data.title;
  $('title').textContent = drafting ? `${data.title} — draft` : data.title;
  $('span').textContent = data.span;
  $('updated').textContent = drafting
    ? `Not sent to ${mine.wife} yet`
    : `Updated ${data.updated_text} (${ago(data.updated)})`;
  $('note').hidden = !data.note;
  $('note-label').textContent = data.note_label || '';
  $('note-text').textContent = data.note || '';
  $('picture').src = `data:image/png;base64,${data.png}`;
  $('picture').alt = `Picture of ${data.title.toLowerCase()}, ${data.span}`;
  $('weeks').replaceChildren(...data.weeks.flatMap(([heading, items]) => {
    const list = document.createElement('ul');
    list.append(...items.map(item => element('li', item)));
    return [element('h2', heading), list];
  }));
  $('legend').textContent = data.legend;
  days = data.days || [];
  boxes = data.boxes || [];
  $('tip').hidden = !days.length;
  // Her button to message him: not on his own phone
  $('foot-message').hidden = Boolean(mine) || !data.message_to;
  $('message').textContent = data.message_label || '';
  $('day-message-btn').textContent = `${data.message_label || ''} about this day`;
  // A day named in the address, the one already showing, today, or the first
  pick(firstPick(days, decodeURIComponent(location.hash.slice(1)), picked, isoDate(new Date())));
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);   // used once
  if (monthly) drawMonth();
  if (monthly && payData) {
    showPay({ section: $('paysec'), dayBox: $('day-pay'), payData, month, date: picked, goTo,
              context: { herKey: saved(KEY), kdf: payBox.kdf, edit: (mine && mine.pay) || null,
                         hisKey: mine ? saved(HIS_KEY) : null } });
  } else {
    hidePay();
  }
  screen('view');
}

const dayName = (date, options) => new Date(`${date}T12:00`).toLocaleDateString('en-US', options);

// The month view: the month's totals, then a calendar of it, each day a strip
// of its 24 hours (the picture's colors) and a word or two
function drawMonth() {
  const months = monthsOf(Object.keys(data.cells));
  if (!months.includes(month)) month = picked && months.includes(picked.slice(0, 7)) ? picked.slice(0, 7) : months[0];
  const at = months.indexOf(month);
  $('cal-prev').disabled = at <= 0 && historyTried;     // earlier months may be in history.json
  $('cal-next').disabled = at >= months.length - 1;
  const [year, number] = month.split('-').map(Number);
  $('cal-title').textContent = dayName(`${month}-01`, { month: 'long', year: 'numeric' });

  const totals = (data.totals || {})[month];
  const counted = Boolean(totals && totals.tafh);
  $('cal-stats').hidden = !counted;
  if (counted) {
    $('stat-tafh').textContent = totals.tafh;
    $('stat-week').textContent = totals.per_week;
    $('stat-nights').textContent = String(totals.nights);
    $('stat-off').textContent = totals.days_off == null ? '–' : String(totals.days_off);
    $('stat-drives-box').hidden = totals.drives == null;       // a page saved before it was counted
    $('stat-drives').textContent = String(totals.drives ?? '');
  }
  // Totals over part of the month: say which part, and why
  const short = date => dayName(date, { month: 'short', day: 'numeric' });
  let part = '';
  if (!counted) {
    part = "Nothing to count yet: this month's schedule isn't out.";
  } else if (totals.from || totals.through) {
    const after = totals.through && new Date(`${totals.through}T12:00`);
    if (after) after.setDate(after.getDate() + 1);
    const why = after && (data.cells[isoDate(after)] || {}).not_out ? " — the rest isn't out yet" : '';
    part = `Totals for ${totals.from ? short(totals.from) : short(`${month}-01`)}`
      + ` – ${totals.through ? short(totals.through) : 'the end of the month'}${why}.`;
  }
  $('cal-part').hidden = !part;
  $('cal-part').textContent = part;

  const today = isoDate(new Date());
  comingDays = mine ? pendingDates() : new Set();
  $('cal-grid').replaceChildren(...monthDays(year, number).map(date => cellFor(date, today)));
  payFocus(month, picked);
}

// From the pay: show that day (its month too) and its details
function goTo(date) {
  pick(date);
  if (!$('day').hidden) $('day').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function cellFor(date, today) {
  const cell = date && data.cells[date];
  const el = document.createElement(cell ? 'button' : 'div');
  el.className = 'cell';
  if (!date) {
    el.classList.add('blank');
    return el;
  }
  const weekday = new Date(`${date}T12:00`).getDay();
  if (weekday === 0 || weekday === 6) el.classList.add('weekend');
  if (date === today) el.classList.add('today');
  if (date === picked) el.classList.add('picked');
  el.append(element('span', String(Number(date.slice(8)))));
  el.firstChild.className = 'n';
  if (!cell) {
    el.classList.add('none');            // before what this schedule kept
    return el;
  }
  el.type = 'button';
  if (cell.not_out) el.classList.add('not-out');
  if (cell.prelim) el.classList.add('prelim');     // from his line award, until AIMS has it
  if (comingDays.has(date)) el.classList.add('pending');   // his change on its way
  if (cell.off) {
    const off = element('span', 'off');        // a day off, 2 AM to 2 AM
    off.className = 'off';
    el.firstChild.append(off);
  }
  const track = document.createElement('div');
  track.className = 'track';
  for (const [x0, x1, kind] of cell.bars) {
    const bar = document.createElement('i');
    bar.className = `bar ${kind}`;
    Object.assign(bar.style, { left: `${x0 * 100}%`, width: `${(x1 - x0) * 100}%` });
    track.append(bar);
  }
  el.append(track);
  const code = allDayCodes()[date];
  const words = [cell.text, code].filter(Boolean).join(' · ') || (cell.not_out ? 'not out yet' : '');
  if (words) {
    el.append(element('span', words));
    el.lastChild.className = 't';
  }
  el.setAttribute('aria-label', `${dayName(date, { weekday: 'long', month: 'short', day: 'numeric' })}: `
    + `${cell.off ? 'day off' : ''}${cell.off && words ? ', ' : ''}${words || (cell.off ? '' : 'home')}`
    + (cell.prelim ? ' (preliminary, from the line award)' : ''));
  el.addEventListener('click', () => {
    pick(date);
    $('day').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
  return el;
}

// AIMS's all-day codes by day (TRP, VCN, SICK…), from pay.json: shown on the
// Month calendar (a TRP day is a day off, paid)
let codesFor = null;
let codes = {};
function allDayCodes() {
  if (codesFor === payData) return codes;
  codesFor = payData;
  codes = {};
  for (const trips of Object.values((payData && payData.trips) || {})) {
    for (const t of trips) {
      if (!t.allday) continue;
      for (let d = new Date(`${t.start}T12:00`); isoDate(d) <= t.end; d.setDate(d.getDate() + 1)) codes[isoDate(d)] = t.trip;
    }
  }
  return codes;
}

function showView(which) {
  view = which;
  keep(VIEW, which);
  if (which === 'month' && picked) month = picked.slice(0, 7);
  render();
}

// The top of the page on his phone: the draft waiting for him, or that nothing is
function minePanel(draft, drafting) {
  // What became of his last answer from the page (sent, updated…)
  $('mine-last').hidden = !mine.status;
  $('mine-last').textContent = mine.status ? `Last: ${mine.status.text} (${mine.status.when})` : '';
  showPending();
  awardPanel();
  $('mine-waiting').hidden = !draft;
  $('mine-none').hidden = Boolean(draft);
  $('mine-none').textContent = `Nothing waiting for you. This is what ${mine.wife} has.`
    + (mine.hers ? ' Tap a day to change it.' : '');
  // "Mail has your reply" goes once the draft it made is here
  if ((draft ? draft.id : null) !== doneFor) $('mine-done').hidden = true;
  if (!draft) return;
  $('mine-title').textContent = `Draft #${draft.id} · not sent to ${mine.wife} yet`;
  $('mine-made').textContent = draft.page
    ? `Made ${draft.made}. Tap a day to change it.`
    : `Made ${draft.made}. It's in your email (drafts from now on show here too).`;
  const lines = [...draft.notes, ...draft.changes.map(line => `Changed: ${line}`)];
  $('mine-notes').replaceChildren(...lines.map(line => element('li', line)));
  $('mine-notes').hidden = !lines.length;
  $('mine-send').textContent = `Send to ${mine.wife}`;
  $('mine-note').textContent = `Note for ${mine.wife}…`;
  $('mine-trips').replaceChildren(...draft.trips.map(([label, text]) => element('li', `${label}  ${text}`)));
  $('mine-trips-box').hidden = !draft.trips.length;
  $('seg').hidden = !draft.page;
  $('see-hers').textContent = `What ${mine.wife} has`;
  $('see-draft').setAttribute('aria-pressed', String(drafting));
  $('see-hers').setAttribute('aria-pressed', String(!drafting));
}

// What his day buttons answer on the page showing: the draft waiting for
// him or, with none waiting, what she has (a new draft then has the change)
function answering() {
  if (!mine) return null;
  if (mine.draft) return mine.draft.page && data === mine.draft.page ? mine.draft : null;
  return mine.hers && data === her ? mine.hers : null;
}

// His answer to the draft: straight to the page's repo when his view can
// write there, else written in Mail for him to send. info: {words, date,
// label} — what it says in plain words, for showing it at once
function reply(line, what, info) {
  const to = answering() || mine.draft;
  closeAsk();
  if (mine.pay) {
    answerOnPage(to, line, what, info);
    return;
  }
  location.href = mailto(mine.to, to.subject, `${line}\n`);
  $('mine-done').textContent = what === 'send'
    ? `Mail has your reply. Tap Send there, and ${mine.wife} gets it a minute or two later.`
    : `Mail has your reply ("${line}"). Tap Send there; ${mine.draft ? 'the corrected draft' : 'a draft with it'} shows here a few minutes later.`;
  $('mine-done').hidden = false;
  doneFor = mine.draft ? mine.draft.id : null;
}

async function answerOnPage(to, line, what, info) {
  const number = Number((/#(\d+)/.exec(to.subject) || [])[1]);
  const key = fromBase64(saved(HIS_KEY).key);
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  // Shown at once, before GitHub or the notifier has it (his ask, Dec 16)
  const item = { id, line, at: Date.now(), saved: false, date: (info && info.date) || null, label: (info && info.label) || null,
                 words: (info && info.words) || (what === 'send' ? `Send to ${mine.wife}` : line) };
  pending.push(item);
  pendingChanged();
  $('mine-done').hidden = true;
  try {
    await update(mine.pay, mine.pay.answers || 'replies.json', async box => {
      const list = box ? await open(box, key) : [];
      list.push({ id, draft: number, text: line, at: new Date().toISOString() });
      return seal(list.slice(-30), key, (box && box.kdf) || draftBox.kdf);
    }, 'Answer');
    item.saved = true;
    pendingChanged();
    doneFor = mine.draft ? mine.draft.id : null;
    watchForNews();
  } catch (e) {
    pending = pending.filter(p => p !== item);
    pendingChanged();
    $('mine-done').textContent = `Couldn't save “${item.words}” (${e.message}). Check the connection and try again.`;
    $('mine-done').hidden = false;
  }
}

// His answers on their way: kept on this phone until the notifier says it
// has acted on them (his view's 'done'), so what he just did shows at once —
// a list at the top, the days outlined, the buttons he tapped ticked
const PENDING = 'pending-answers';
let pending = (saved(PENDING) || []).filter(p => p && p.id);

function pendingChanged() {
  keep(PENDING, pending);
  showPending();
  if (data && picked) pick(picked);                  // the day, its buttons, the calendar
}

function prunePending() {
  const done = new Set((mine && mine.done) || []);
  const stale = Date.now() - 15 * 60e3;             // never acted on (an old draft…): let go
  const left = pending.filter(p => !done.has(p.id) && p.at > stale);
  if (left.length !== pending.length) {
    pending = left;
    keep(PENDING, pending);
  }
}

function showPending() {
  const list = $('mine-pending');
  list.hidden = !pending.length || !mine;
  list.replaceChildren(...(pending.length ? [element('li', 'Your changes:')] : []),
    ...pending.map(p => element('li', `${p.words} · ${!p.saved ? 'saving…'
      : p.line === 'SEND' ? 'saved, going out within a minute…' : 'saved, updating the draft…'}`)));
  if (pending.length) list.firstChild.className = 'pending-head';
}

// The days his waiting answers touch: a trip's days, or the day itself
function pendingDates(list = pending) {
  const acts = (answering() || mine && (mine.draft || mine.hers) || {}).actions || {};
  const out = new Set();
  for (const p of list) {
    if (p.label) {
      for (const [date, act] of Object.entries(acts)) if (act.trips.some(([label]) => label === p.label)) out.add(date);
    }
    if (p.date && !p.label) out.add(p.date);
  }
  return out;
}

// After something goes to the notifier: look for what it made — every 5
// seconds (only a changed file downloads) until his changes are in, up to 5 min
function watchForNews() {
  clearInterval(newsTimer);
  let looks = 0;
  newsTimer = setInterval(() => {
    refresh();
    looks++;
    if (looks >= 60 || (!pending.length && looks >= 3)) clearInterval(newsTimer);
  }, 5000);
}

// His line award: read here, only his own line saved (with his code, like his
// answers); the notifier puts it on the calendar as preliminary until AIMS has
// that month, in a draft he Sends as usual
const EMPLOYEE = 'award-employee';      // his employee number: finds his line; this phone only
const LIP_LINE = 'award-lip';           // his last award's row, for his LIP Trip Calendar; this phone only
let awardLine = null;

const monthName = month => new Date(`${month}-01T12:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const shortDay = iso => new Date(`${iso}T12:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

function awardMessage(text) {
  $('award-msg').hidden = !text;
  $('award-msg').textContent = text || '';
}

function awardPanel() {
  $('award').hidden = !mine.pay;            // saving needs his view's token
  const list = mine.awards || [];
  $('award-saved').hidden = !list.length;
  $('award-saved').textContent = list.map(a => `${monthName(a.month)}: ${a.trips} trip${a.trips === 1 ? '' : 's'}, `
    + `saved ${a.saved}`).join(' · ');
  $('award-emp-row').hidden = Boolean(saved(EMPLOYEE));
  $('lip-link').hidden = !mine.lip;
  if (mine.lip) $('lip-link').href = mine.lip;
  $('lip-note').hidden = !mine.lip || !saved(LIP_LINE);
}

// Opening his LIP Trip Calendar copies his line from the last award read
// here, for its "Paste from Schedule app" (it can't read this app itself)
function copyForLip() {
  const lip = saved(LIP_LINE);
  if (!lip || !navigator.clipboard) return;
  navigator.clipboard.writeText(JSON.stringify(lip)).then(
    () => awardMessage(`Your ${monthName(lip.month)} line is copied: in LIP, tap “Paste from Schedule app” and paste it.`),
    () => awardMessage("Couldn't copy your line for LIP. Add the line calendar PDF there instead."));
}

function pickAward() {
  if (!saved(EMPLOYEE)) {
    const number = $('award-emp').value.replace(/\D/g, '');
    if (!number) {
      $('award-emp-row').hidden = false;
      awardMessage('Enter your employee number first.');
      $('award-emp').focus();
      return;
    }
    keep(EMPLOYEE, number);
    $('award-emp-row').hidden = true;
  }
  awardMessage('');
  $('award-file').click();
}

async function readAwardFile() {
  const file = $('award-file').files[0];
  $('award-file').value = '';
  if (!file) return;
  awardLine = null;
  $('award-trips').hidden = $('award-save').hidden = true;
  awardMessage('Reading the PDF…');
  try {
    const read = await readAward(file, saved(EMPLOYEE));
    const line = read && read.line;
    if (!line) {
      awardMessage(`Employee number ${saved(EMPLOYEE)} isn't in that PDF. Check the number and try again.`);
      $('award-emp').value = saved(EMPLOYEE);
      forget(EMPLOYEE);
      $('award-emp-row').hidden = false;
      return;
    }
    if (!line.trips.length && !line.other.length) {
      awardMessage(`Your line in ${monthName(line.month)} has no trips I could read.`);
      return;
    }
    awardLine = line;
    keep(LIP_LINE, read.lip);          // for his LIP Trip Calendar: copied when he opens it
    $('lip-note').hidden = !mine.lip;
    const minutes = line.trips.reduce((sum, t) => {
      const [h, m] = (t.credit || '0:0').split(':').map(Number);
      return sum + h * 60 + m;
    }, 0);
    // A trip carried in from the month before is already in AIMS
    const carried = t => t.start < payDays(line.month)[0];
    const count = line.trips.filter(t => !carried(t)).length;
    const lineValue = line.credit ? line.credit.replace(/^0+(?=\d)/, '') : '';
    awardMessage(`${monthName(line.month)}: ${count} trip${count === 1 ? '' : 's'}`
      + (lineValue ? `, line value ${lineValue} (the month's PPE threshold)`
        : minutes ? `, ${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')} credit` : '')
      + `. Only this goes on the calendar, nothing else from the PDF.`);
    $('award-trips').replaceChildren(...line.trips.map(t => element('li',
      `${shortDay(t.start)}${t.end !== t.start ? ` – ${shortDay(t.end)}` : ''} · ${t.id}`
      + `${t.places.length ? ` · ${t.places.join(', ')}` : ''} · ${t.report}–${t.release}`
      + `${t.credit ? ` · ${t.credit.replace(/^0+(?=\d)/, '')}` : ''}`
      + (carried(t) ? ' (carried in: already in AIMS)' : ''))),
      ...line.other.map(a => element('li', `${shortDay(a.date)} · ${a.code} ${a.start}–${a.end}`)));
    $('award-trips').hidden = false;
    $('award-save').textContent = `Put ${monthName(line.month)} on the calendar`;
    $('award-save').hidden = false;
  } catch (e) {
    awardMessage(`Couldn't read that PDF (${e.message}).`);
  }
}

async function saveAward() {
  if (!awardLine) return;
  const key = fromBase64(saved(HIS_KEY).key);
  const line = awardLine;
  $('award-save').disabled = true;
  awardMessage('Saving…');
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  try {
    await update(mine.pay, mine.pay.answers || 'replies.json', async box => {
      const list = box ? await open(box, key) : [];
      list.push({ id, line, at: new Date().toISOString() });
      return seal(list.slice(-30), key, (box && box.kdf) || draftBox.kdf);
    }, 'Line award');
    pending.push({ id, line: '', words: `${monthName(line.month)} line award`, at: Date.now(), saved: true, date: null, label: null });
    pendingChanged();
    awardLine = null;
    $('award-save').hidden = $('award-trips').hidden = true;
    awardMessage(`Saved. In a few minutes a draft with ${monthName(line.month)} shows at the top `
      + `(preliminary until AIMS has it). Send it to ${mine.wife} when it looks right.`);
    watchForNews();
  } catch (e) {
    awardMessage(`Couldn't save it (${e.message}). Check the connection and try again.`);
  } finally {
    $('award-save').disabled = false;
  }
}

// A question before the reply (a time, a flight, a note), asked in place;
// describe(answer): it in words, for showing it at once
function ask(where, label, hint, build, describe) {
  const form = $('ask');
  $('ask-label').textContent = label;
  $('ask-input').placeholder = hint;
  $('ask-input').value = '';
  form.onsubmit = event => {
    event.preventDefault();
    const text = $('ask-input').value.trim().replace(/\s*\n\s*/g, ' ');   // one line
    if (text) reply(build(text), null, describe ? describe(text) : null);
  };
  where.after(form);
  form.hidden = false;
  $('ask-input').focus();
}

function closeAsk() {
  $('ask').hidden = true;
}

// One day's details under the picture, and that day outlined on it
function pick(date) {
  const i = days.findIndex(day => day.date === date);
  $('day').hidden = i < 0;
  $('mark').hidden = true;
  if (i < 0) return;
  if (picked !== date) closeAsk();
  picked = date;
  const day = days[i];
  $('day-title').textContent = day.title;
  $('day-sub').textContent = day.sub;
  // His changes to this day on their way show here at once
  const coming = mine ? pending.filter(p => pendingDates([p]).has(date)) : [];
  const note = [day.note, ...coming.map(p => `Your change: ${p.words} (updating the draft…).`)].filter(Boolean).join(' ');
  $('day-note').hidden = !note;
  $('day-note').textContent = note;
  $('day-items').replaceChildren(...day.items.map(([time, what, more]) => {
    const item = document.createElement('li');
    const words = element('span', what);
    if (more) words.append(element('small', more));
    item.append(element('span', time), words);
    item.firstChild.className = 'at';
    return item;
  }));
  $('prev').disabled = i === 0;
  $('next').disabled = i === days.length - 1;
  dayActions(day);
  $('day-message').hidden = Boolean(mine) || !data.message_to;
  if (!$('cal').hidden) {                 // the month view follows the day picked
    month = date.slice(0, 7);
    drawMonth();
  }
  const spot = boxes.find(b => b[0] === date);
  if (spot) {
    const [, x0, y0, x1, y1] = spot;
    Object.assign($('mark').style, { left: `${x0 * 100}%`, top: `${y0 * 100}%`,
                                     width: `${(x1 - x0) * 100}%`, height: `${(y1 - y0) * 100}%` });
    $('mark').hidden = false;
  }
}

// On his phone: what he can change about the day
function dayActions(day) {
  const to = answering();
  const act = to && to.actions[day.date];
  const groups = to ? dayButtons(act) : [];
  $('day-acts').hidden = !groups.length;
  $('day-acts').replaceChildren(...groups.flatMap(({ title, buttons }) => {
    const heading = document.createElement('p');
    heading.append(element('b', title));
    const row = document.createElement('div');
    row.className = 'chips';
    // A trip's buttons, or the day off's; in words for showing at once
    const label = act.trips.some(([trip]) => trip === title) ? title : null;
    const said = text => ({ words: `${label || act.ref}: ${text}`, date: day.date, label });
    row.append(...buttons.map(button => {
      const done = !button.ask && pending.some(p => p.line === button.line);   // tapped, on its way
      const chip = element('button', done ? `✓ ${button.text}` : button.text);
      chip.type = 'button';
      chip.className = done ? 'chip on' : 'chip';
      chip.addEventListener('click', () => button.ask
        ? ask(row, button.ask, button.hint, button.line, answer => said(`${button.text.replace('…', '')} ${answer}`))
        : reply(button.line, null, said(button.text)));
      return chip;
    }));
    return [heading, row];
  }));
}

function step(by) {
  const next = days[days.findIndex(day => day.date === picked) + by];
  if (next) pick(next.date);
}

// Opens a fetched file with a key this phone kept; null if it won't
async function opened(file, name) {
  const key = saved(name);
  if (!file || !key || key.salt !== file.kdf.salt) return null;
  try {
    return await open(file, fromBase64(key.key));
  } catch {
    return null;
  }
}

async function refresh() {
  const hisPhone = Boolean(saved(HIS_KEY));
  try {
    const [hers, his, pays] = await Promise.all([fetchFile('data.json'),
                                                 hisPhone ? fetchFile('draft.json') : null,
                                                 fetchFile('pay.json').catch(() => null)]);
    if (!hers) throw new Error('no data.json');
    [box, draftBox, payBox] = [hers, his, pays];
  } catch {
    if (!box) {
      screen('trouble');
      return;
    }
  }
  const now = `${box.iv} ${draftBox ? draftBox.iv : ''} ${payBox ? payBox.iv : ''}`;
  if (now === shown) {
    if (view === 'month') reloadPay();     // his pay entries may be newer
    return;
  }
  if (hisPhone && draftBox) {
    const his = await opened(draftBox, HIS_KEY);
    if (his) {
      mine = his;
      prunePending();                  // what the notifier has done comes off
      keep(KEY, his.her_key);           // his phone shows her page too
    } else if (draftBox.kdf.salt !== (saved(HIS_KEY) || {}).salt || !mine) {
      forget(HIS_KEY);                 // his code changed: asked for again
      mine = null;
    }
  }
  her = await opened(box, KEY);
  if (!her) forget(KEY);
  if (!her && !mine) {
    showLock(false);
    return;
  }
  payData = await opened(payBox, KEY);
  shown = now;
  render();
}

function showLock(cancel) {
  $('cancel').hidden = !cancel;
  $('wrong').hidden = true;
  $('passphrase').value = '';
  screen('lock');
}

// A code: hers opens data.json; his opens draft.json (and, through it, hers)
async function tryCode(code) {
  try {
    const key = await keyFor(code, box.kdf);
    her = await open(box, key);
    keep(KEY, { salt: box.kdf.salt, key: toBase64(key) });
    forget(HIS_KEY);                   // her code on this phone: her page, no drafts
    mine = null;
    return true;
  } catch {}
  const file = draftBox || await fetchFile('draft.json').catch(() => null);
  if (!file) return false;
  try {
    const key = await keyFor(code, file.kdf);
    mine = await open(file, key);
    draftBox = file;
    keep(HIS_KEY, { salt: file.kdf.salt, key: toBase64(key) });
    keep(KEY, mine.her_key);
    her = await opened(box, KEY);
    return true;
  } catch {
    return false;
  }
}

async function unlock(code) {
  if (trying || !box || !words(code)) return;
  trying = true;
  $('wrong').hidden = true;
  $('go').disabled = true;
  let ok = false;
  try {
    ok = await tryCode(code);
  } finally {
    $('go').disabled = false;
    trying = false;
  }
  const typed = $('passphrase').value;
  if (ok) {
    // Kept for good: the code is never asked for again on this phone
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    $('passphrase').value = '';
    $('passphrase').blur();
    seeing = 'draft';
    payData = await opened(payBox, KEY);
    shown = `${box.iv} ${draftBox && mine ? draftBox.iv : ''} ${payBox ? payBox.iv : ''}`;
    render();
  } else if (typed !== code && /^\d+$/.test(typed) && typed.length >= TRY_AT) {
    unlock(typed);                      // more was typed meanwhile (a longer code)
  } else if (typed === code) {
    $('wrong').hidden = false;
  }
}

$('unlock').addEventListener('submit', event => {
  event.preventDefault();
  unlock($('passphrase').value);
});
// A code of digits only: the 6th is enough (a passphrase of words waits for Open)
$('passphrase').addEventListener('input', () => {
  const code = $('passphrase').value;
  $('wrong').hidden = true;
  if (/^\d+$/.test(code) && code.length >= TRY_AT) unlock(code);
});
$('retry').addEventListener('click', refresh);
$('cancel').addEventListener('click', () => screen('view'));
$('switch').addEventListener('click', () => showLock(true));
// Tapping a day on the picture shows its details
$('pic').addEventListener('click', event => {
  const rect = $('picture').getBoundingClientRect();
  const date = dayAt(boxes, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  if (!date) return;
  pick(date);
  $('day').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
});
$('prev').addEventListener('click', () => step(-1));
$('next').addEventListener('click', () => step(1));
$('view-weeks').addEventListener('click', () => showView('weeks'));
$('view-month').addEventListener('click', () => showView('month'));
$('cal-prev').addEventListener('click', async () => {
  let months = monthsOf(Object.keys(data.cells));
  if (months.indexOf(month) <= 0 && !historyTried) {
    // Back past the schedule's first month: the months gone by, fetched now
    $('cal-prev').disabled = true;
    await loadHistory();
    addHistory(data);
    days = data.days || days;
    months = monthsOf(Object.keys(data.cells));
  }
  month = months[Math.max(months.indexOf(month) - 1, 0)];
  drawMonth();
});
$('cal-next').addEventListener('click', () => {
  const months = monthsOf(Object.keys(data.cells));
  month = months[Math.min(months.indexOf(month) + 1, months.length - 1)];
  drawMonth();
});
// Refresh: the page loaded again, newest schedule and all, on the same day
$('reload').addEventListener('click', () => {
  if (picked) history.replaceState(null, '', `#${picked}`);
  location.reload();
});
$('zoom').addEventListener('click', () => {
  const zoomed = $('frame').classList.toggle('zoomed');
  $('zoom').textContent = zoomed ? 'Zoom out' : 'Zoom in';
  const spot = boxes.find(b => b[0] === picked);     // the picked day stays in view
  if (zoomed && spot) $('frame').scrollLeft = spot[1] * $('pic').offsetWidth - 16;
});
// His buttons
$('mine-send').addEventListener('click', () => reply('SEND', 'send'));
$('award-pick').addEventListener('click', pickAward);
$('award-file').addEventListener('change', readAwardFile);
$('award-save').addEventListener('click', saveAward);
$('lip-link').addEventListener('click', copyForLip);     // the link still opens it
$('mine-note').addEventListener('click', () => ask(
  $('mine-note').parentElement, `A note for ${mine.wife}, in her email as you type it`,
  'Your words', text => `note: ${text}`));
$('ask-cancel').addEventListener('click', closeAsk);
$('see-draft').addEventListener('click', () => {
  seeing = 'draft';
  render();
});
$('see-hers').addEventListener('click', () => {
  seeing = 'hers';
  render();
});
// Hers: an email to him, about the day showing or the schedule
$('day-message-btn').addEventListener('click', () => {
  const day = days.find(d => d.date === picked);
  location.href = mailto(data.message_to, `About ${day ? day.title : 'the schedule'}`, '');
});
$('message').addEventListener('click', () => {
  location.href = mailto(data.message_to, 'About the schedule', '');
});
// Back on screen (opened from the home screen again): look for a newer one
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});

// Opened in Safari rather than from the home screen: say how to put it there
if (navigator.standalone === false) $('hint').hidden = false;
view = ['month', 'pay'].includes(saved(VIEW)) ? 'month' : 'weeks';      // (Pay was a view of its own for a day)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
refresh();
