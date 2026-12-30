/* Group classes at a gym (Trainnery): the timetable, bookings and the waiting list.
 *
 * Pure functions over one file per gym, like visits.js and retention.js — no I/O, so every rule
 * can be tested against a plain object:
 *
 *   classes-<gymId>.json {
 *     rules:    { openDays, cancelHours, maxActive, promoteHours }
 *     types:    [{ id, name, about, minutes, cap, room }]                what the gym offers
 *     slots:    [{ id, typeId, weekday, time, instructorId, room, cap, from, until }]   the weekly timetable
 *     sessions: { '<slotId>@<date>': { cancelled?, reason?, instructorId?, skip?, booked: [...], waiting: [...] } }
 *     standing: [{ userId, slotId, at }]          "book me into this one every week"
 *     credits:  { <userId>: [{ id, n, left, expires, note, at, by }] }   class packs the gym loaded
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
 * Standing bookings: a member who goes every Tuesday at 20:00 is booked in as soon as each
 * Tuesday opens for booking (autoBook, run by the server's sweep). Giving up one date puts them
 * in that session's `skip`, so it is not booked again behind their back.
 *
 * Class packs: when the gym turns on `useCredits`, a booking costs the class's `cost` in credits,
 * taken from the pack that runs out first. Nothing is paid in the app — the gym sells the pack
 * at the desk and loads it here. A seat given up in time, or a class the gym calls off, gives the
 * credits back; a late cancel or a no-show keeps them. Places on the waiting list cost nothing
 * until they turn into a seat; someone with no credits left is passed over, not removed.
 * An unlimited pack (a monthly plan) pays for any class until it expires; it never runs down.
 *
 * Spots: a class with `spots` has numbered places (bikes, mats) 1…cap. A member picks one; the
 * desk and the waiting list get the lowest free one.
 *
 * Reminders: `remindHours` before a class, everyone holding a seat hears about it once
 * (dueReminders, run by the sweep) — unless they booked inside that window, when they hardly
 * need reminding.
 *
 * Times are the gym's wall clock (`tz`, Caracas by default), so a class "Monday 07:00" stays at
 * 07:00 for the people who go to it whatever the server's own clock says.
 */
import crypto from 'node:crypto';

export const DEFAULT_TZ = 'America/Caracas';
export const DEFAULT_RULES = { openDays: 7, cancelHours: 2, maxActive: 4, promoteHours: 1, remindHours: 2, useCredits: 0 };
const RULE_BOUNDS = { openDays: [1, 30], cancelHours: [0, 48], maxActive: [0, 30], promoteHours: [0, 24], remindHours: [0, 24], useCredits: [0, 1] };
export const MAX_TYPES = 60;
export const MAX_SLOTS = 400;
export const MAX_CAP = 200;
export const KEEP_DAYS = 120;              // past sessions kept (attendance and misses); older ones drop off
export const MISS_DAYS = 60;               // the window the "misses" count looks back over
export const MAX_STANDING = 7;             // standing bookings per member
export const MAX_PACK = 200;               // credits in one pack
export const MAX_COST = 10;                // credits one class can cost
const HOUR = 3600000, DAY = 86400000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class ClassError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export const HTTP_FOR = { bad: 400, invalid: 404, closed: 409, full: 409, limit: 409, already: 409, not_booked: 404, credits: 409, spot: 409 };

export function ensureShape(file) {
  file.rules = { ...DEFAULT_RULES, ...(file.rules || {}) };
  file.types = Array.isArray(file.types) ? file.types : [];
  file.slots = Array.isArray(file.slots) ? file.slots : [];
  file.sessions = file.sessions && typeof file.sessions === 'object' ? file.sessions : {};
  file.standing = Array.isArray(file.standing) ? file.standing : [];
  file.credits = file.credits && typeof file.credits === 'object' && !Array.isArray(file.credits) ? file.credits : {};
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
  const v = { name, about: longText(body.about, 600), minutes: whole(body.minutes ?? 60, 10, 240, 'the duration'), cap: whole(body.cap ?? 12, 1, MAX_CAP, 'the class size'), room: text(body.room, 40),
    spots: !!body.spots, cost: whole(body.cost ?? 1, 0, MAX_COST, 'the credits per class') };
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
 *  `isStaff(id)` says whether someone may teach at this gym. `opts` { now, tz, told: [] }: when
 *  given, sessions the change leaves behind are dropped and refunded, and `told` gets who had them. */
export function saveSlot(file, body, isStaff, today, opts = {}) {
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
    const was = { ...cur };
    Object.assign(cur, v);
    const told = dropOrphans(file, cur, was, opts);
    if (Array.isArray(opts.told)) opts.told.push(...told);
    return cur;
  }
  if (file.slots.length >= MAX_SLOTS) throw new ClassError('limit', `the timetable holds up to ${MAX_SLOTS} classes a week`);
  const slot = { id: id('s'), ...v };
  file.slots.push(slot);
  return slot;
}

/** After a slot's day, dates or time change, sessions still to come that it no longer runs (or
 *  now runs at another time) are dropped like a cancelled class: seats are paid back and
 *  everyone booked or waiting is returned, to be told. Past sessions keep their attendance.
 *  Without `now` (old callers) nothing is dropped. */
function dropOrphans(file, slot, was, { now, tz = DEFAULT_TZ } = {}) {
  if (now == null) return [];
  const told = [];
  for (const [key, s] of Object.entries(file.sessions)) {
    if (!key.startsWith(slot.id + '@')) continue;
    const date = key.slice(slot.id.length + 1);
    if (startMs(date, was.time, tz) <= now) continue;
    if (runsOn(slot, date) && slot.time === was.time) continue;
    for (const b of s.booked) if (b.state === 'booked') refund(file, b.userId, b.paid);
    if (!s.cancelled) told.push(...s.booked.filter(b => b.state === 'booked').map(b => ({ userId: b.userId, date })), ...s.waiting.map(w => ({ userId: w.userId, date })));
    delete file.sessions[key];
  }
  return told;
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
    for (const b of s.booked) if (b.state === 'booked') refund(file, b.userId, b.paid);
    if (!s.cancelled) told.push(...s.booked.filter(b => b.state === 'booked').map(b => ({ userId: b.userId, date })), ...s.waiting.map(w => ({ userId: w.userId, date })));
    delete file.sessions[key];
  }
  file.slots = file.slots.filter(x => x !== slot);
  file.standing = file.standing.filter(x => x.slotId !== slotId);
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

/** Whether an account may still be booked or moved up (the API sets this: a disabled account is
 *  not). Classes on their own know nothing about accounts, so everyone counts by default. */
let accountOk = () => true;
export function setAccountCheck(fn) { accountOk = typeof fn === 'function' ? fn : () => true; }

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

/* ---------------- class packs ---------------- */

const costOf = (file, r) => (file.rules.useCredits ? (r.type.cost ?? 1) : 0);
const usable = (k, today) => (k.unlimited || k.left > 0) && (!k.expires || k.expires >= today);
// the pack that runs out first goes first; packs that never expire go last
const byExpiry = (a, b) => (a.expires || '9999').localeCompare(b.expires || '9999') || a.at.localeCompare(b.at);

/** Credits a person can still spend, not counting an unlimited pack. */
export function creditsLeft(file, userId, today) {
  ensureShape(file);
  return (file.credits[userId] || []).filter(k => usable(k, today) && !k.unlimited).reduce((n, k) => n + k.left, 0);
}
/** The unlimited pack that pays for this person's classes today, if any (the one lasting longest). */
const unlimitedPack = (file, userId, today) => (file.credits[userId] || []).filter(k => k.unlimited && usable(k, today)).sort(byExpiry).pop() || null;
export function hasUnlimited(file, userId, today) { ensureShape(file); return !!unlimitedPack(file, userId, today); }
const canPay = (file, userId, cost, today) => !cost || !!unlimitedPack(file, userId, today) || creditsLeft(file, userId, today) >= cost;

/** Takes `cost` credits. Returns what was taken from which pack ([] when free), or null when
 *  there are not enough. */
function charge(file, userId, cost, today) {
  if (!cost) return [];
  const free = unlimitedPack(file, userId, today);
  if (free) return [{ id: free.id, n: 0 }];                    // nothing to take, nothing to give back
  const packs = (file.credits[userId] || []).filter(k => usable(k, today) && !k.unlimited).sort(byExpiry);
  if (packs.reduce((n, k) => n + k.left, 0) < cost) return null;
  const paid = [];
  for (const k of packs) {
    if (!cost) break;
    const n = Math.min(k.left, cost);
    k.left -= n; cost -= n; paid.push({ id: k.id, n });
  }
  return paid;
}

/** Gives credits back to the packs they came from (a pack the gym deleted keeps nothing). */
function refund(file, userId, paid) {
  for (const p of paid || []) {
    const k = (file.credits[userId] || []).find(x => x.id === p.id);
    if (k) k.left = Math.min(k.n, k.left + p.n);
  }
}

/** The gym loads a pack it sold at the desk. */
export function addCredits(file, userId, body, now, tz = DEFAULT_TZ, by = null) {
  ensureShape(file);
  const unlimited = !!body.unlimited;
  const n = unlimited ? 0 : whole(body.n, 1, MAX_PACK, 'the number of classes');
  const expires = body.expires && ISO_DAY.test(body.expires) ? body.expires : null;
  if (expires && expires < dayIn(now, tz)) throw new ClassError('bad', 'the pack expires before today');
  const list = (file.credits[userId] ||= []);
  const k = { id: id('k'), n, left: n, ...(unlimited ? { unlimited: true } : {}), expires, note: text(body.note, 60), at: new Date(now).toISOString(), by };
  list.push(k);
  return k;
}

/** Takes a pack away (loaded by mistake, refunded at the desk). */
export function deleteCredits(file, userId, packId) {
  ensureShape(file);
  const list = file.credits[userId] || [];
  if (!list.some(k => k.id === packId)) throw new ClassError('invalid', 'no such pack');
  file.credits[userId] = list.filter(k => k.id !== packId);
  if (!file.credits[userId].length) delete file.credits[userId];
}

/** A person's packs, newest first, and what they can still spend. */
export function creditsOf(file, userId, today) {
  ensureShape(file);
  const packs = (file.credits[userId] || []).slice().sort((a, b) => b.at.localeCompare(a.at))
    .map(k => ({ id: k.id, n: k.n, left: k.left, unlimited: !!k.unlimited, expires: k.expires, note: k.note, at: k.at, expired: !!k.expires && k.expires < today }));
  const u = unlimitedPack(file, userId, today);
  return { left: creditsLeft(file, userId, today), unlimited: !!u, unlimitedUntil: u ? u.expires : null, packs };
}

/* ---------------- spots ---------------- */

const takenSpots = (s, but = null) => seated(s).filter(b => b !== but && b.spot).map(b => b.spot);
/** The spot someone gets: the one they asked for if it is free, else the lowest free one. */
function pickSpot(cap, taken, wanted = null) {
  if (wanted != null && wanted !== '') {
    const n = Number(wanted);
    if (!Number.isInteger(n) || n < 1 || n > cap) throw new ClassError('bad', `the spot must be a number from 1 to ${cap}`);
    if (taken.includes(n)) throw new ClassError('spot', 'someone already has this spot');
    return n;
  }
  for (let n = 1; n <= cap; n++) if (!taken.includes(n)) return n;
  return null;
}

/** A seat for `userId` in session `s`: what it costs them, and the booking. A late cancel of
 *  their own is replaced, and what they paid for it carries over (they are not charged twice). */
function seat(file, r, s, userId, now, today, extra = {}) {
  const late = s.booked.find(b => b.userId === userId && b.state === 'late');
  const paid = late?.paid || charge(file, userId, costOf(file, r), today);
  return { paid, make: spot => {
    s.booked = s.booked.filter(b => b.userId !== userId);
    const b = { userId, at: new Date(now).toISOString(), state: 'booked', ...extra };
    if (paid?.length) b.paid = paid;
    if (!paid) b.unpaid = true;
    if (spot) b.spot = spot;
    s.booked.push(b);
    return b;
  } };
}

/** Moves people from the waiting list into free seats while it is not too late. Someone who can't
 *  pay for the seat is passed over. Returns who moved. */
function fill(file, r, now, tz = DEFAULT_TZ) {
  const s = file.sessions[r.key];
  if (!s || s.cancelled || r.start - now < file.rules.promoteHours * HOUR) return [];
  const today = dayIn(now, tz), moved = [];
  let i = 0;
  while (i < s.waiting.length && seated(s).length < r.cap) {
    const w = s.waiting[i];
    // passed over, keeping their place: a disabled account, or someone already at the gym's
    // limit of upcoming classes (unless the desk put them in line)
    if (!accountOk(w.userId) || (!w.force && file.rules.maxActive && activeCount(file, w.userId, now, tz) >= file.rules.maxActive)) { i++; continue; }
    const st = seat(file, r, s, w.userId, now, today, { from: 'waiting' });
    if (!st.paid) { i++; continue; }
    s.waiting.splice(i, 1);
    st.make(r.type.spots ? pickSpot(r.cap, takenSpots(s)) : null);
    moved.push(w.userId);
  }
  return moved;
}

const skipFor = (file, r, s, userId) => {
  if (!file.standing.some(x => x.userId === userId && x.slotId === r.slot.id)) return;
  s.skip ||= [];
  if (!s.skip.includes(userId)) s.skip.push(userId);
};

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
export function book(file, userId, key, now, tz = DEFAULT_TZ, { force = false, by, spot = null, from = null } = {}) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  if (r.session.cancelled) throw new ClassError('closed', 'this class was cancelled');
  if (r.start <= now) throw new ClassError('closed', 'this class has already started');
  if (!force && r.start > now + file.rules.openDays * DAY) throw new ClassError('closed', `bookings open ${file.rules.openDays} days before the class`);
  const s = sessionOf(file, key);
  if (mineIn(s, userId)) throw new ClassError('already', 'you already have a seat in this class');
  if (s.waiting.some(w => w.userId === userId)) throw new ClassError('already', 'you are already on the waiting list');
  const at = new Date(now).toISOString(), today = dayIn(now, tz), cost = costOf(file, r);
  const broke = () => new ClassError('credits', cost === 1 ? 'this class costs 1 credit and you have none left' : `this class costs ${cost} credits and you do not have enough`);
  if (seated(s).length < r.cap) {
    if (!force && file.rules.maxActive && activeCount(file, userId, now, tz) >= file.rules.maxActive)
      throw new ClassError('limit', `you can hold up to ${file.rules.maxActive} upcoming classes at a time`);
    const place = r.type.spots ? pickSpot(r.cap, takenSpots(s), spot) : null;   // before paying: a taken spot costs nothing
    const st = seat(file, r, s, userId, now, today, { ...(by ? { by } : {}), ...(from ? { from } : {}) });
    if (!st.paid && !force) throw broke();
    st.make(place);
    return place ? { state: 'booked', spot: place } : { state: 'booked' };
  }
  if (!force && file.rules.maxActive && activeCount(file, userId, now, tz) >= file.rules.maxActive)
    throw new ClassError('limit', `you can hold up to ${file.rules.maxActive} upcoming classes at a time`);
  if (!force && !canPay(file, userId, cost, today)) throw broke();
  s.waiting.push(force ? { userId, at, force: true } : { userId, at });
  return { state: 'waiting', position: s.waiting.length };
}

/** Gives up a seat or a place on the waiting list. A seat given up inside the cancel window
 *  counts as a late cancel. Returns who moved up from the waiting list. */
export function cancel(file, userId, key, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  const s = file.sessions[key];
  const w = s?.waiting.findIndex(x => x.userId === userId) ?? -1;
  if (w >= 0) { s.waiting.splice(w, 1); skipFor(file, r, s, userId); return { late: false, moved: [] }; }
  const b = s && s.booked.find(x => x.userId === userId && x.state === 'booked');
  if (!b) throw new ClassError('not_booked', 'you have no seat in this class');
  if (r.start <= now) throw new ClassError('closed', 'this class has already started');
  const late = !r.session.cancelled && r.start - now < file.rules.cancelHours * HOUR;
  if (late) { b.state = 'late'; b.lateAt = new Date(now).toISOString(); delete b.spot; }
  else { s.booked = s.booked.filter(x => x !== b); refund(file, userId, b.paid); }
  skipFor(file, r, s, userId);
  return { late, moved: fill(file, r, now, tz) };
}

/** The gym takes someone off one class (a seat or the waiting list). Never a late cancel: what
 *  they paid goes back. Returns who moved up. */
export function removeFrom(file, key, userId, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  const s = file.sessions[key];
  if (!s || !(s.booked.some(b => b.userId === userId) || s.waiting.some(w => w.userId === userId))) throw new ClassError('not_booked', 'this person has no seat in this class');
  if (r.start > now) for (const b of s.booked) if (b.userId === userId && b.state === 'booked' && !s.cancelled) refund(file, userId, b.paid);
  s.booked = s.booked.filter(b => b.userId !== userId);
  s.waiting = s.waiting.filter(w => w.userId !== userId);
  skipFor(file, r, s, userId);
  return r.start > now ? fill(file, r, now, tz) : [];
}

/** A member swaps to another free spot. */
export function moveSpot(file, userId, key, spot, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const r = resolve(file, key, tz);
  if (!r.type.spots) throw new ClassError('bad', 'this class has no spots to pick');
  if (r.start <= now) throw new ClassError('closed', 'this class has already started');
  const s = file.sessions[key];
  const b = s && s.booked.find(x => x.userId === userId && x.state === 'booked');
  if (!b) throw new ClassError('not_booked', 'you have no seat in this class');
  b.spot = pickSpot(r.cap, takenSpots(s, b), spot);
  return b.spot;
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
  if (restore) {
    if (!s.cancelled) return { told: [], moved: [] };
    delete s.cancelled; delete s.reason;
    // the seats come back as they were, paid again where the credits are there
    const today = dayIn(now, tz);
    for (const b of s.booked) if (b.refunded) {
      delete b.refunded;
      const paid = charge(file, b.userId, costOf(file, r), today);
      if (paid?.length) b.paid = paid; else if (!paid) b.unpaid = true;
    }
    return { told: [], moved: fill(file, r, now, tz) };
  }
  if (!s.cancelled) for (const b of s.booked) if (b.state === 'booked' && b.paid) { refund(file, b.userId, b.paid); delete b.paid; b.refunded = true; }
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
    for (const userId of fill(file, r, now, tz)) moved.push({ userId, key });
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
    if (s.skip) s.skip = s.skip.filter(u => u !== userId);
    let r = null; try { r = resolve(file, key, tz); } catch { /* off the timetable */ }
    if (r && r.start <= now) { s.booked = s.booked.filter(b => b.userId !== userId || b.state !== 'booked'); continue; }
    s.booked = s.booked.filter(b => b.userId !== userId);
    if (r) for (const u of fill(file, r, now, tz)) moved.push({ userId: u, key });
  }
  file.standing = file.standing.filter(x => x.userId !== userId);
  delete file.credits[userId];
  return moved;
}

/** Drops sessions older than KEEP_DAYS and empty ones nobody touched. Returns true when something went. */
export function prune(file, today) {
  ensureShape(file);
  const oldest = addDays(today, -KEEP_DAYS);
  let changed = false;
  for (const [key, s] of Object.entries(file.sessions)) {
    const k = parseKey(key);
    if (!k || k.date < oldest || (!s.cancelled && !s.instructorId && !s.booked.length && !s.waiting.length && !s.skip?.length)) { delete file.sessions[key]; changed = true; }
  }
  // packs used up or run out long ago
  for (const [userId, list] of Object.entries(file.credits)) {
    const keep = list.filter(k => !((k.expires && k.expires < oldest) || (k.left === 0 && !k.unlimited && k.at.slice(0, 10) < oldest)));
    if (keep.length !== list.length) { changed = true; if (keep.length) file.credits[userId] = keep; else delete file.credits[userId]; }
  }
  return changed;
}

/* ---------------- standing bookings and reminders ---------------- */

/** "Every week": turns a standing booking on or off. Turning it on clears the dates the member
 *  had given up, and books what is already open. Returns the bookings it made. */
export function setStanding(file, userId, slotId, on, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  if (!file.slots.some(x => x.id === slotId)) throw new ClassError('invalid', 'no such class on the timetable');
  file.standing = file.standing.filter(x => !(x.userId === userId && x.slotId === slotId));
  if (!on) return [];
  if (file.standing.filter(x => x.userId === userId).length >= MAX_STANDING) throw new ClassError('limit', `you can book up to ${MAX_STANDING} classes every week`);
  file.standing.push({ userId, slotId, at: new Date(now).toISOString() });
  for (const [key, s] of Object.entries(file.sessions)) if (key.startsWith(slotId + '@') && s.skip) s.skip = s.skip.filter(u => u !== userId);
  return autoBook(file, now, tz, userId);
}

/** Books every standing booking into the sessions now open for booking. One that can't go
 *  through (the member's limit, no credits) is tried again next time. A full class puts them on
 *  the waiting list. Returns [{ userId, key, state, position? }] — the new ones only. */
export function autoBook(file, now, tz = DEFAULT_TZ, only = null) {
  ensureShape(file);
  const today = dayIn(now, tz), out = [];
  for (const st of file.standing.slice()) {
    if (only && st.userId !== only) continue;
    if (!accountOk(st.userId)) continue;   // kept, and back in use if the account is enabled again
    const slot = file.slots.find(x => x.id === st.slotId); if (!slot) continue;
    for (let i = 0; i <= file.rules.openDays; i++) {
      const date = addDays(today, i);
      if (!runsOn(slot, date)) continue;
      const key = slot.id + '@' + date;
      let r; try { r = resolve(file, key, tz); } catch { continue; }
      if (r.start <= now || r.start > now + file.rules.openDays * DAY) continue;
      const s = file.sessions[key];
      if (s && (s.cancelled || s.skip?.includes(st.userId) || s.booked.some(b => b.userId === st.userId) || s.waiting.some(w => w.userId === st.userId))) continue;
      try { out.push({ userId: st.userId, key, ...book(file, st.userId, key, now, tz, { from: 'standing' }) }); }
      catch { /* tried again on the next sweep */ }
    }
  }
  return out;
}

/** Seats whose class starts within remindHours and that haven't been reminded. Marks them, and
 *  returns the ones booked before that window opened. */
export function dueReminders(file, now, tz = DEFAULT_TZ) {
  ensureShape(file);
  const hrs = file.rules.remindHours;
  if (!hrs) return [];
  const out = [];
  for (const [key, s] of Object.entries(file.sessions)) {
    if (s.cancelled) continue;
    const due = s.booked.filter(b => b.state === 'booked' && !b.reminded);
    if (!due.length) continue;
    let r; try { r = resolve(file, key, tz); } catch { continue; }
    if (r.start <= now || r.start - now > hrs * HOUR) continue;
    for (const b of due) { b.reminded = true; if (Date.parse(b.at) < r.start - hrs * HOUR) out.push({ userId: b.userId, key }); }
  }
  return out;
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
      const own = viewer ? mineIn(s, viewer) : null;
      const mine = viewer ? (own?.state === 'booked' || own?.state === 'attended' ? 'booked' : s.waiting.some(w => w.userId === viewer) ? 'waiting' : null) : null;
      out.push({
        key, slotId: slot.id, date, time: slot.time, start: r.start, end: r.end, typeId: r.type.id, name: r.type.name, about: r.type.about, minutes: r.type.minutes,
        room: r.room, cap: r.cap, taken: seated(s).length, waiting: s.waiting.length,
        instructor: r.instructorId ? { id: r.instructorId, ...(names(r.instructorId) || { name: '?' }) } : null,
        cancelled: !!s.cancelled, reason: s.reason || '',
        started: r.start <= now, opens: r.start - file.rules.openDays * DAY,
        mine, position: mine === 'waiting' ? s.waiting.findIndex(w => w.userId === viewer) + 1 : null,
        lateIfCancelled: r.start - now < file.rules.cancelHours * HOUR,
        cost: costOf(file, r), spots: !!r.type.spots, ...(r.type.spots ? { spotsTaken: takenSpots(s) } : {}),
        mySpot: mine === 'booked' ? own.spot || null : null,
        standing: !!viewer && file.standing.some(x => x.userId === viewer && x.slotId === slot.id)
      });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.name.localeCompare(b.name));
}

/** One session's list for the gym: who holds a seat, in booking order, and who waits. */
export function roster(file, key, tz = DEFAULT_TZ) {
  const r = resolve(file, key, tz);
  const s = r.session;
  return { booked: s.booked.map(b => ({ userId: b.userId, at: b.at, state: b.state, from: b.from || null, by: b.by || null, spot: b.spot || null, unpaid: !!b.unpaid })), waiting: s.waiting.map(w => ({ userId: w.userId, at: w.at })) };
}
