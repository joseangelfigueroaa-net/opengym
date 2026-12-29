/* Group classes at a gym (Trainnery): the timetable, bookings and the waiting list.
 *
 * Pure functions over one file per gym, like visits.js and retention.js — no I/O, so every rule
 * can be tested against a plain object:
 *
 *   classes-<gymId>.json {
 *     rules:    { openDays, cancelHours, maxActive, promoteHours }
 *     types:    [{ id, name, about, minutes, cap, room }]                what the gym offers
 *     slots:    [{ id, typeId, weekday, time, instructorId, room, cap, from, until }]   the weekly timetable
 *     sessions: { '<slotId>@<date>': { cancelled?, reason?, instructorId?, booked: [...], waiting: [...] } }
 *   }
 *
 * A session is one slot on one date. It only gets an entry once something happens to it (a
 * booking, a cancellation); until then it exists only in the timetable.
 *
 *   booked[]   { userId, at, state: 'booked' | 'late' | 'attended' | 'noshow', by? }
 *              'late' is a booking cancelled inside the cancel window: the seat goes back, the
 *              miss is kept so the gym can see it. 'attended' / 'noshow' are set by the gym.
 *   waiting[]  { userId, at }   first come, first served
 *
 * The waiting list fills itself: when a seat frees up, the first person waiting gets it and
 * hears about it. Close to the start (promoteHours) nobody is moved in any more — a seat that
 * appears an hour before class is no use to someone who stopped planning on it.
 *
 * Times are the gym's wall clock (`tz`, Caracas by default), so a class "Monday 07:00" stays at
 * 07:00 for the people who go to it whatever the server's own clock says.
 */
import crypto from 'node:crypto';

export const DEFAULT_TZ = 'America/Caracas';
export const DEFAULT_RULES = { openDays: 7, cancelHours: 2, maxActive: 4, promoteHours: 1 };
const RULE_BOUNDS = { openDays: [1, 30], cancelHours: [0, 48], maxActive: [0, 30], promoteHours: [0, 24] };
export const MAX_TYPES = 60;
export const MAX_SLOTS = 400;
export const MAX_CAP = 200;
export const KEEP_DAYS = 120;              // past sessions kept (attendance and misses); older ones drop off
export const MISS_DAYS = 60;               // the window the "misses" count looks back over
const HOUR = 3600000, DAY = 86400000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class ClassError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export const HTTP_FOR = { bad: 400, invalid: 404, closed: 409, full: 409, limit: 409, already: 409, not_booked: 404 };

export function ensureShape(file) {
  file.rules = { ...DEFAULT_RULES, ...(file.rules || {}) };
  file.types = Array.isArray(file.types) ? file.types : [];
  file.slots = Array.isArray(file.slots) ? file.slots : [];
  file.sessions = file.sessions && typeof file.sessions === 'object' ? file.sessions : {};
  return file;
}

/* ---------------- time ---------------- */

// How far `tz` is ahead of UTC at the instant `ms`, in ms.
function offsetAt(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(ms).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}
const validTz = tz => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
export const tzOf = gym => (gym?.tz && validTz(gym.tz) ? gym.tz : DEFAULT_TZ);

/** The instant a wall-clock date and time happen in `tz`. */
export function startMs(date, time, tz = DEFAULT_TZ) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const first = guess - offsetAt(guess, tz);
  return guess - offsetAt(first, tz);          // a second pass settles the days the clocks change
}
/** The calendar day in `tz` at the instant `ms`. */
export const dayIn = (ms, tz = DEFAULT_TZ) => new Date(ms + offsetAt(ms, tz)).toISOString().slice(0, 10);
const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const weekdayOf = date => new Date(date + 'T00:00:00Z').getUTCDay();   // 0 Sunday … 6 Saturday

/* ---------------- what the gym sets up ---------------- */

const id = p => p + crypto.randomBytes(6).toString('hex');
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const longText = (v, max) => String(v ?? '').trim().slice(0, max);
const whole = (v, lo, hi, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) throw new ClassError('bad', `${what} must be a whole number from ${lo} to ${hi}`);
  return n;
};
const optCap = v => (v === '' || v == null ? null : whole(v, 1, MAX_CAP, 'the class size'));

export function setRules(file, body) {
  ensureShape(file);
  const next = { ...file.rules };
  for (const [k, [lo, hi]] of Object.entries(RULE_BOUNDS)) if (body[k] !== undefined) next[k] = whole(body[k], lo, hi, k);
  file.rules = next;
  return next;
}

/** Creates a kind of class, or updates it when `body.id` names one. */
export function saveType(file, body) {
  ensureShape(file);
  const name = text(body.name, 60);
  if (!name) throw new ClassError('bad', 'the class needs a name');
  const v = { name, about: longText(body.about, 600), minutes: whole(body.minutes ?? 60, 10, 240, 'the duration'), cap: whole(body.cap ?? 12, 1, MAX_CAP, 'the class size'), room: text(body.room, 40) };
  if (body.id) {
    const cur = file.types.find(x => x.id === body.id);
    if (!cur) throw new ClassError('invalid', 'no such class');
    Object.assign(cur, v);
    return cur;
  }
  if (file.types.length >= MAX_TYPES) throw new ClassError('limit', `a gym can have up to ${MAX_TYPES} classes`);
  const type = { id: id('c'), ...v };
  file.types.push(type);
  return type;
}

/** A class can only go once nothing is scheduled for it. */
export function deleteType(file, typeId) {
  ensureShape(file);
  if (!file.types.some(x => x.id === typeId)) throw new ClassError('invalid', 'no such class');
  if (file.slots.some(s => s.typeId === typeId)) throw new ClassError('bad', 'take this class off the timetable first');
  file.types = file.types.filter(x => x.id !== typeId);
}

/** Puts a class on the weekly timetable, or changes a slot when `body.id` names one.
 *  `isStaff(id)` says whether someone may teach at this gym. */
export function saveSlot(file, body, isStaff, today) {
  ensureShape(file);
  const type = file.types.find(x => x.id === body.typeId);
  if (!type) throw new ClassError('invalid', 'no such class');
  const weekday = whole(body.weekday, 0, 6, 'the weekday');
  const time = String(body.time || '');
  if (!HHMM.test(time)) throw new ClassError('bad', 'the time must look like 07:30');
  const instructorId = body.instructorId ? String(body.instructorId) : null;
  if (instructorId && !isStaff(instructorId)) throw new ClassError('bad', 'this instructor does not work at your gym');
  const from = body.from && ISO_DAY.test(body.from) ? body.from : today;
  const until = body.until && ISO_DAY.test(body.until) ? body.until : null;
  if (until && until < from) throw new ClassError('bad', 'the last day comes before the first');
  const v = { typeId: type.id, weekday, time, instructorId, room: text(body.room, 40), cap: optCap(body.cap), from, until };
  if (body.id) {
    const cur = file.slots.find(x => x.id === body.id);
    if (!cur) throw new ClassError('invalid', 'no such class on the timetable');
    Object.assign(cur, v);
    return cur;
  }
  if (file.slots.length >= MAX_SLOTS) throw new ClassError('limit', `the timetable holds up to ${MAX_SLOTS} classes a week`);
  const slot = { id: id('s'), ...v };
  file.slots.push(slot);
  return slot;
}

/** Takes a slot off the timetable. Bookings for it still to come are dropped; returns who had
 *  one (or was waiting), so they can be told. */
export function deleteSlot(file, slotId, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const slot = file.slots.find(x => x.id === slotId);
  if (!slot) throw new ClassError('invalid', 'no such class on the timetable');
  const told = [];
  for (const [key, s] of Object.entries(file.sessions)) {
    if (!key.startsWith(slotId + '@')) continue;
    const date = key.slice(slotId.length + 1);
    if (startMs(date, slot.time, tz) <= now) continue;            // past sessions keep their attendance
    if (!s.cancelled) told.push(...s.booked.filter(b => b.state === 'booked').map(b => ({ userId: b.userId, date })), ...s.waiting.map(w => ({ userId: w.userId, date })));
    delete file.sessions[key];
  }
  file.slots = file.slots.filter(x => x !== slot);
  // what is left of the past stays readable: the slot's details move onto its old sessions
  for (const [key, s] of Object.entries(file.sessions)) if (key.startsWith(slotId + '@')) s.gone = { typeId: slot.typeId, time: slot.time, room: slot.room, instructorId: slot.instructorId };
  return told;
}

/** Someone stops working at the gym: their slots go back to "instructor to be confirmed". */
export function forgetInstructor(file, userId) {
  ensureShape(file);
  let changed = false;
  for (const s of file.slots) if (s.instructorId === userId) { s.instructorId = null; changed = true; }
  for (const s of Object.values(file.sessions)) if (s.instructorId === userId) { delete s.instructorId; changed = true; }
  return changed;
}

/* ---------------- sessions ---------------- */

const parseKey = key => {
  const m = /^(s[0-9a-f]+)@(\d{4}-\d{2}-\d{2})$/.exec(String(key || ''));
  return m ? { slotId: m[1], date: m[2] } : null;
};
const runsOn = (slot, date) => weekdayOf(date) === slot.weekday && date >= slot.from && (!slot.until || date <= slot.until);
const sessionOf = (file, key) => (file.sessions[key] ||= { booked: [], waiting: [] });

/** The scheduled session behind a key, with everything needed to judge a booking. */
export function resolve(file, key, tz = DEFAULT_TZ) {
  ensureShape(file);
  const k = parseKey(key);
  const slot = k && file.slots.find(x => x.id === k.slotId);
  if (!slot || !runsOn(slot, k.date)) throw new ClassError('invalid', 'this class is not on the timetable');
  const type = file.types.find(x => x.id === slot.typeId);
  if (!type) throw new ClassError('invalid', 'this class is not on the timetable');
  const s = file.sessions[key] || { booked: [], waiting: [] };
  const start = startMs(k.date, slot.time, tz);
  return { key, slot, type, date: k.date, start, end: start + type.minutes * 60000, session: s,
    cap: slot.cap || type.cap, instructorId: s.instructorId || slot.instructorId || null, room: slot.room || type.room };
}

const seated = s => s.booked.filter(b => b.state === 'booked' || b.state === 'attended');
const mineIn = (s, userId) => s.booked.find(b => b.userId === userId && b.state !== 'late');

/** Moves people from the waiting list into free seats while it is not too late. Returns who moved. */
function fill(file, r, now) {
  const s = file.sessions[r.key];
  if (!s || s.cancelled || r.start - now < file.rules.promoteHours * HOUR) return [];
  const moved = [];
  while (s.waiting.length && seated(s).length < r.cap) {
    const w = s.waiting.shift();
    s.booked = s.booked.filter(b => b.userId !== w.userId);       // a late cancel of their own is replaced
    s.booked.push({ userId: w.userId, at: new Date(now).toISOString(), state: 'booked', from: 'waiting' });
    moved.push(w.userId);
  }
  return moved;
}

/** Upcoming bookings a person holds at this gym (seats, not places on a waiting list). */
export function activeCount(file, userId, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  let n = 0;
  for (const [key, s] of Object.entries(file.sessions)) {
    if (s.cancelled || !s.booked.some(b => b.userId === userId && b.state === 'booked')) continue;
    try { if (resolve(file, key, tz).start > now) n++; } catch { /* off the timetable */ }
  }
  return n;
}

/** Books a seat, or a place on the waiting list when the class is full. `force` is the gym
 *  booking someone in from the desk: no booking window and no limit on active bookings. */
export function book(file, userId, key, now, tz = DEFAULT_TZ, { force = false, by } = {}) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  if (r.session.cancelled) throw new ClassError('closed', 'this class was cancelled');
  if (r.start <= now) throw new ClassError('closed', 'this class has already started');
  if (!force && r.start > now + file.rules.openDays * DAY) throw new ClassError('closed', `bookings open ${file.rules.openDays} days before the class`);
  const s = sessionOf(file, key);
  if (mineIn(s, userId)) throw new ClassError('already', 'you already have a seat in this class');
  if (s.waiting.some(w => w.userId === userId)) throw new ClassError('already', 'you are already on the waiting list');
  const at = new Date(now).toISOString();
  if (seated(s).length < r.cap) {
    if (!force && file.rules.maxActive && activeCount(file, userId, now, tz) >= file.rules.maxActive)
      throw new ClassError('limit', `you can hold up to ${file.rules.maxActive} upcoming classes at a time`);
    s.booked = s.booked.filter(b => b.userId !== userId);       // a late cancel of their own is replaced
    s.booked.push({ userId, at, state: 'booked', ...(by ? { by } : {}) });
    return { state: 'booked' };
  }
  s.waiting.push({ userId, at });
  return { state: 'waiting', position: s.waiting.length };
}

/** Gives up a seat or a place on the waiting list. A seat given up inside the cancel window
 *  counts as a late cancel. Returns who moved up from the waiting list. */
export function cancel(file, userId, key, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  const s = file.sessions[key];
  const w = s?.waiting.findIndex(x => x.userId === userId) ?? -1;
  if (w >= 0) { s.waiting.splice(w, 1); return { late: false, moved: [] }; }
  const b = s && s.booked.find(x => x.userId === userId && x.state === 'booked');
  if (!b) throw new ClassError('not_booked', 'you have no seat in this class');
  if (r.start <= now) throw new ClassError('closed', 'this class has already started');
  const late = !r.session.cancelled && r.start - now < file.rules.cancelHours * HOUR;
  if (late) { b.state = 'late'; b.lateAt = new Date(now).toISOString(); }
  else s.booked = s.booked.filter(x => x !== b);
  return { late, moved: fill(file, r, now) };
}

/** The gym marks who came (or didn't). Coming in clears a late cancel too. */
export function mark(file, key, userId, state, tz = DEFAULT_TZ) {
  ensureShape(file);
  if (!['attended', 'noshow', 'booked'].includes(state)) throw new ClassError('bad', 'unknown attendance');
  resolve(file, key, tz);
  const s = file.sessions[key];
  const b = s && s.booked.find(x => x.userId === userId);
  if (!b) throw new ClassError('not_booked', 'this person has no seat in this class');
  b.state = state;
  return b;
}

/** The gym calls off one session (or brings it back). Returns who held a seat or waited (to tell
 *  them it is off) and, on bringing it back, who moved in from the waiting list. */
export function cancelSession(file, key, now, tz = DEFAULT_TZ, { reason = '', restore = false } = {}) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  if (r.start <= now) throw new ClassError('closed', 'this class has already started');
  const s = sessionOf(file, key);
  if (restore) { delete s.cancelled; delete s.reason; return { told: [], moved: fill(file, r, now) }; }
  s.cancelled = true;
  s.reason = text(reason, 140);
  return { told: [...s.booked.filter(b => b.state === 'booked').map(b => b.userId), ...s.waiting.map(w => w.userId)], moved: [] };
}

/** Someone else teaches this one session. */
export function setSessionInstructor(file, key, instructorId, isStaff, tz = DEFAULT_TZ) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  if (instructorId && !isStaff(instructorId)) throw new ClassError('bad', 'this instructor does not work at your gym');
  const s = sessionOf(file, key);
  if (!instructorId || instructorId === r.slot.instructorId) delete s.instructorId; else s.instructorId = instructorId;
  return s;
}

/** The size of a class went up: people waiting move in. Returns who moved, per session. */
export function refill(file, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const moved = [];
  for (const key of Object.keys(file.sessions)) {
    let r; try { r = resolve(file, key, tz); } catch { continue; }
    for (const userId of fill(file, r, now)) moved.push({ userId, key });
  }
  return moved;
}

/** A person leaves the gym (or the app): their seats still to come and their places on waiting
 *  lists go, and the seats go to whoever is waiting. Returns who moved up. */
export function forgetMember(file, userId, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const moved = [];
  for (const [key, s] of Object.entries(file.sessions)) {
    s.waiting = s.waiting.filter(w => w.userId !== userId);
    let r = null; try { r = resolve(file, key, tz); } catch { /* off the timetable */ }
    if (r && r.start <= now) { s.booked = s.booked.filter(b => b.userId !== userId || b.state !== 'booked'); continue; }
    s.booked = s.booked.filter(b => b.userId !== userId);
    if (r) for (const u of fill(file, r, now)) moved.push({ userId: u, key });
  }
  return moved;
}

/** Drops sessions older than KEEP_DAYS and empty ones nobody touched. Returns true when something went. */
export function prune(file, today) {
  ensureShape(file);
  const oldest = addDays(today, -KEEP_DAYS);
  let changed = false;
  for (const [key, s] of Object.entries(file.sessions)) {
    const k = parseKey(key);
    if (!k || k.date < oldest || (!s.cancelled && !s.instructorId && !s.booked.length && !s.waiting.length)) { delete file.sessions[key]; changed = true; }
  }
  return changed;
}

/** Late cancels and no-shows a person has had in the last MISS_DAYS. */
export function missesOf(file, userId, today) {
  ensureShape(file);
  const since = addDays(today, -MISS_DAYS);
  let late = 0, noshow = 0;
  for (const [key, s] of Object.entries(file.sessions)) {
    const k = parseKey(key); if (!k || k.date < since) continue;
    for (const b of s.booked) if (b.userId === userId) { if (b.state === 'late') late++; else if (b.state === 'noshow') noshow++; }
  }
  return { late, noshow };
}

/* ---------------- what people see ---------------- */

/** Every session from `from` for `days` days, in start order. `viewer` adds their own seat or
 *  place in line; `names(id)` gives { name, avatar } for an instructor. */
export function timetable(file, { from, days = 7, now, tz = DEFAULT_TZ, viewer = null, names = () => null, instructor = null }) {
  ensureShape(file);
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    for (const slot of file.slots) {
      if (!runsOn(slot, date)) continue;
      const key = slot.id + '@' + date;
      let r; try { r = resolve(file, key, tz); } catch { continue; }
      if (instructor && r.instructorId !== instructor) continue;
      const s = r.session;
      const mine = viewer ? (mineIn(s, viewer)?.state === 'booked' || mineIn(s, viewer)?.state === 'attended' ? 'booked' : s.waiting.some(w => w.userId === viewer) ? 'waiting' : null) : null;
      out.push({
        key, date, time: slot.time, start: r.start, end: r.end, typeId: r.type.id, name: r.type.name, about: r.type.about, minutes: r.type.minutes,
        room: r.room, cap: r.cap, taken: seated(s).length, waiting: s.waiting.length,
        instructor: r.instructorId ? { id: r.instructorId, ...(names(r.instructorId) || { name: '?' }) } : null,
        cancelled: !!s.cancelled, reason: s.reason || '',
        started: r.start <= now, opens: r.start - file.rules.openDays * DAY,
        mine, position: mine === 'waiting' ? s.waiting.findIndex(w => w.userId === viewer) + 1 : null,
        lateIfCancelled: r.start - now < file.rules.cancelHours * HOUR
      });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}

/** One session's list for the gym: who holds a seat, in booking order, and who waits. */
export function roster(file, key, tz = DEFAULT_TZ) {
  const r = resolve(file, key, tz);
  const s = r.session;
  return { booked: s.booked.map(b => ({ userId: b.userId, at: b.at, state: b.state, from: b.from || null, by: b.by || null })), waiting: s.waiting.map(w => ({ userId: w.userId, at: w.at })) };
}
