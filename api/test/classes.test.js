import test from 'node:test';
import assert from 'node:assert/strict';
import * as CL from '../trainer/classes.js';

const TZ = 'America/Caracas';                         // UTC-4, no daylight saving
// Monday 2026-11-16, 10:00 in Caracas
const NOW = Date.parse('2026-11-16T14:00:00Z');
const H = 3600000;
const staff = new Set(['ana', 'luis']);
const isStaff = id => staff.has(id);
const code = fn => { try { fn(); } catch (e) { return e.code; } return null; };

// Spinning on Tuesdays at 07:00 with Ana, 2 seats; Yoga on Mondays at 18:00 with Luis.
function setup(rules = {}) {
  const f = CL.ensureShape({});
  CL.setRules(f, rules);
  const spin = CL.saveType(f, { name: 'Spinning', minutes: 45, cap: 2, room: 'Sala 1' });
  const yoga = CL.saveType(f, { name: 'Yoga', minutes: 60, cap: 10 });
  const tue = CL.saveSlot(f, { typeId: spin.id, weekday: 2, time: '07:00', instructorId: 'ana' }, isStaff, '2026-11-01');
  const mon = CL.saveSlot(f, { typeId: yoga.id, weekday: 1, time: '18:00', instructorId: 'luis', room: 'Terraza' }, isStaff, '2026-11-01');
  return { f, spin, yoga, tue, mon, k: (slot, date) => slot.id + '@' + date };
}

test('times are the gym\'s wall clock', () => {
  assert.equal(CL.startMs('2026-11-17', '07:00', TZ), Date.parse('2026-11-17T11:00:00Z'));
  assert.equal(CL.dayIn(Date.parse('2026-11-17T02:00:00Z'), TZ), '2026-11-16', '22:00 in Caracas is still the day before');
  // a zone with daylight saving: Madrid is UTC+1 in winter, UTC+2 in summer
  assert.equal(CL.startMs('2026-01-12', '07:00', 'Europe/Madrid'), Date.parse('2026-01-12T06:00:00Z'));
  assert.equal(CL.startMs('2026-07-13', '07:00', 'Europe/Madrid'), Date.parse('2026-07-13T05:00:00Z'));
  assert.equal(CL.tzOf({ tz: 'Not/AZone' }), CL.DEFAULT_TZ);
});

test('the gym sets up classes and a weekly timetable; bad input is refused', () => {
  const { f, spin, tue } = setup();
  assert.equal(code(() => CL.saveType(f, { name: '  ' })), 'bad');
  assert.equal(code(() => CL.saveType(f, { name: 'X', cap: 0 })), 'bad');
  assert.equal(code(() => CL.saveSlot(f, { typeId: spin.id, weekday: 9, time: '07:00' }, isStaff, '2026-11-01')), 'bad');
  assert.equal(code(() => CL.saveSlot(f, { typeId: spin.id, weekday: 1, time: '7am' }, isStaff, '2026-11-01')), 'bad');
  assert.equal(code(() => CL.saveSlot(f, { typeId: spin.id, weekday: 1, time: '07:00', instructorId: 'stranger' }, isStaff, '2026-11-01')), 'bad', 'only the gym\'s staff teach');
  assert.equal(code(() => CL.deleteType(f, spin.id)), 'bad', 'a class on the timetable cannot be deleted');
  CL.saveType(f, { id: spin.id, name: 'Spinning 45', minutes: 45, cap: 3, room: 'Sala 1' });
  assert.equal(f.types.find(x => x.id === spin.id).name, 'Spinning 45');
  assert.equal(code(() => CL.setRules(f, { openDays: 0 })), 'bad');
  assert.deepEqual(CL.setRules(f, { cancelHours: 6 }), { ...CL.DEFAULT_RULES, cancelHours: 6 });
  const week = CL.timetable(f, { from: '2026-11-16', days: 7, now: NOW, tz: TZ, names: id => ({ name: id.toUpperCase() }) });
  assert.deepEqual(week.map(s => [s.date, s.time, s.name]), [['2026-11-16', '18:00', 'Yoga'], ['2026-11-17', '07:00', 'Spinning 45']]);
  assert.equal(week[1].instructor.name, 'ANA');
  assert.equal(week[1].room, 'Sala 1', 'the class\'s room when the slot names none');
  assert.equal(week[0].room, 'Terraza');
  assert.equal(code(() => CL.resolve(f, tue.id + '@2026-11-18', TZ)), 'invalid', 'Spinning does not run on Wednesdays');
});

test('booking: a seat while there is room, then the waiting list in order', () => {
  const { f, tue, k } = setup();
  const key = k(tue, '2026-11-17');
  assert.deepEqual(CL.book(f, 'm1', key, NOW, TZ), { state: 'booked' });
  assert.deepEqual(CL.book(f, 'm2', key, NOW, TZ), { state: 'booked' });
  assert.deepEqual(CL.book(f, 'm3', key, NOW, TZ), { state: 'waiting', position: 1 });
  assert.deepEqual(CL.book(f, 'm4', key, NOW, TZ), { state: 'waiting', position: 2 });
  assert.equal(code(() => CL.book(f, 'm1', key, NOW, TZ)), 'already');
  assert.equal(code(() => CL.book(f, 'm3', key, NOW, TZ)), 'already');
  const s = CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ, viewer: 'm4' })[0];
  assert.equal(s.taken, 2); assert.equal(s.waiting, 2);
  assert.equal(s.mine, 'waiting'); assert.equal(s.position, 2);
});

test('a seat freed early goes to the first person waiting; one freed late counts as a late cancel', () => {
  const { f, tue, k } = setup({ cancelHours: 2, promoteHours: 1 });
  const key = k(tue, '2026-11-17');                                   // starts 2026-11-17T11:00Z
  for (const u of ['m1', 'm2', 'm3', 'm4']) CL.book(f, u, key, NOW, TZ);
  assert.deepEqual(CL.cancel(f, 'm1', key, NOW, TZ), { late: false, moved: ['m3'] });
  assert.equal(CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ, viewer: 'm3' })[0].mine, 'booked');
  // 90 minutes before: inside the cancel window, still time to move m4 in
  const late = Date.parse('2026-11-17T09:30:00Z');
  assert.deepEqual(CL.cancel(f, 'm2', key, late, TZ), { late: true, moved: ['m4'] });
  assert.deepEqual(CL.missesOf(f, 'm2', '2026-11-17'), { late: 1, noshow: 0 });
  // 30 minutes before: too late to move anyone in
  CL.book(f, 'm5', key, late, TZ);                                    // full again: m5 waits
  assert.deepEqual(CL.cancel(f, 'm3', key, Date.parse('2026-11-17T10:30:00Z'), TZ), { late: true, moved: [] });
  assert.equal(code(() => CL.cancel(f, 'm4', key, Date.parse('2026-11-17T11:00:00Z'), TZ)), 'closed', 'not after it started');
  assert.equal(code(() => CL.cancel(f, 'nobody', key, NOW, TZ)), 'not_booked');
  // leaving the waiting list is never late
  assert.deepEqual(CL.cancel(f, 'm5', key, Date.parse('2026-11-17T10:50:00Z'), TZ), { late: false, moved: [] });
});

test('bookings open openDays before the class', () => {
  const { f, tue, k } = setup({ openDays: 7 });
  assert.equal(code(() => CL.book(f, 'm1', k(tue, '2026-11-24'), NOW, TZ)), 'closed', '7 days 21 hours ahead');
  assert.equal(code(() => CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ)), null);
  assert.equal(code(() => CL.book(f, 'm1', k(tue, '2026-11-24'), NOW, TZ, { force: true })), null, 'the desk can book ahead');
  assert.equal(code(() => CL.book(f, 'm2', k(tue, '2026-11-10'), NOW, TZ)), 'closed', 'not in the past');
});

test('a person holds up to maxActive upcoming seats; the waiting list does not count', () => {
  const { f, mon, tue, yoga, k } = setup({ maxActive: 2 });
  const wed = CL.saveSlot(f, { typeId: yoga.id, weekday: 3, time: '18:00' }, isStaff, '2026-11-01');
  CL.book(f, 'm1', k(mon, '2026-11-16'), NOW, TZ);
  CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  assert.equal(code(() => CL.book(f, 'm1', k(wed, '2026-11-18'), NOW, TZ)), 'limit');
  assert.equal(code(() => CL.book(f, 'm1', k(wed, '2026-11-18'), NOW, TZ, { force: true })), null);
  // a class that already happened no longer counts
  assert.equal(CL.activeCount(f, 'm1', Date.parse('2026-11-17T12:00:00Z'), TZ), 1);
});

test('the gym cancels a session (and brings it back), marks attendance, changes the teacher', () => {
  const { f, tue, k } = setup();
  const key = k(tue, '2026-11-17');
  CL.book(f, 'm1', key, NOW, TZ); CL.book(f, 'm2', key, NOW, TZ); CL.book(f, 'm3', key, NOW, TZ);
  assert.deepEqual(CL.cancelSession(f, key, NOW, TZ, { reason: 'Mantenimiento' }), { told: ['m1', 'm2', 'm3'], moved: [] });
  assert.equal(code(() => CL.book(f, 'm4', key, NOW, TZ)), 'closed');
  const s = CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ })[0];
  assert.equal(s.cancelled, true); assert.equal(s.reason, 'Mantenimiento');
  assert.deepEqual(CL.cancel(f, 'm1', key, Date.parse('2026-11-17T10:30:00Z'), TZ), { late: false, moved: [] }, 'leaving a cancelled class is never late');
  assert.deepEqual(CL.cancelSession(f, key, NOW, TZ, { restore: true }), { told: [], moved: ['m3'] }, 'back on: the seat m1 gave up goes to m3');
  assert.equal(CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ })[0].cancelled, false);
  CL.mark(f, key, 'm2', 'attended', TZ);
  CL.mark(f, key, 'm3', 'noshow', TZ);
  assert.equal(code(() => CL.mark(f, key, 'm9', 'attended', TZ)), 'not_booked');
  assert.deepEqual(CL.missesOf(f, 'm3', '2026-11-17'), { late: 0, noshow: 1 });
  assert.equal(code(() => CL.setSessionInstructor(f, key, 'stranger', isStaff, TZ)), 'bad');
  CL.setSessionInstructor(f, key, 'luis', isStaff, TZ);
  assert.equal(CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ })[0].instructor.id, 'luis');
  assert.equal(CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ, instructor: 'ana' }).length, 0, 'Ana does not teach it this week');
});

test('a bigger class lets the waiting list in; leaving the gym frees seats; a deleted slot tells who was booked', () => {
  const { f, spin, tue, k } = setup();
  const key = k(tue, '2026-11-17');
  for (const u of ['m1', 'm2', 'm3', 'm4', 'm5']) CL.book(f, u, key, NOW, TZ);
  CL.saveType(f, { id: spin.id, name: 'Spinning', minutes: 45, cap: 3 });
  assert.deepEqual(CL.refill(f, NOW, TZ), [{ userId: 'm3', key }]);
  assert.deepEqual(CL.forgetMember(f, 'm1', NOW, TZ), [{ userId: 'm4', key }]);
  assert.deepEqual(CL.roster(f, key, TZ).waiting.map(w => w.userId), ['m5']);
  const told = CL.deleteSlot(f, tue.id, NOW, TZ);
  assert.deepEqual(told.map(x => x.userId).sort(), ['m2', 'm3', 'm4', 'm5']);
  assert.equal(f.slots.some(s => s.id === tue.id), false);
  assert.equal(code(() => CL.resolve(f, key, TZ)), 'invalid');
});

test('someone leaving the staff leaves their classes without a teacher, not off the timetable', () => {
  const { f, tue } = setup();
  assert.equal(CL.forgetInstructor(f, 'ana'), true);
  assert.equal(f.slots.find(s => s.id === tue.id).instructorId, null);
  assert.equal(CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ })[0].instructor, null);
});

test('old and untouched sessions are pruned', () => {
  const { f, tue, k } = setup();
  CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  f.sessions[k(tue, '2026-06-02')] = { booked: [{ userId: 'm1', state: 'attended' }], waiting: [] };
  f.sessions[k(tue, '2026-11-24')] = { booked: [], waiting: [] };
  assert.equal(CL.prune(f, '2026-11-16'), true);
  assert.deepEqual(Object.keys(f.sessions), [k(tue, '2026-11-17')]);
});

/* ---------------- phase 2: packs, spots, standing bookings, reminders ---------------- */

test('class packs: a seat costs credits, given back in time, kept on a late cancel', () => {
  const { f, tue, mon, k } = setup({ useCredits: 1 });
  const today = '2026-11-16';
  assert.equal(code(() => CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ)), 'credits', 'no pack, no seat');
  assert.equal(code(() => CL.addCredits(f, 'm1', { n: 0 }, NOW, TZ)), 'bad');
  assert.equal(code(() => CL.addCredits(f, 'm1', { n: 2, expires: '2026-11-01' }, NOW, TZ)), 'bad', 'not already expired');
  const later = CL.addCredits(f, 'm1', { n: 5 }, NOW, TZ, 'owner');
  const soon = CL.addCredits(f, 'm1', { n: 1, expires: '2026-11-30' }, NOW, TZ, 'owner');
  assert.equal(CL.creditsLeft(f, 'm1', today), 6);
  CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  assert.equal(soon.left, 0, 'the pack that runs out first goes first');
  assert.equal(CL.creditsLeft(f, 'm1', today), 5);
  CL.cancel(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);                    // 21 h ahead: in time
  assert.equal(soon.left, 1, 'given back to the pack it came from');
  CL.book(f, 'm1', k(mon, '2026-11-16'), NOW + 7 * H, TZ);               // 1 h before: late if cancelled
  assert.equal(CL.cancel(f, 'm1', k(mon, '2026-11-16'), NOW + 7 * H, TZ).late, true);
  assert.equal(CL.creditsLeft(f, 'm1', today), 5, 'a late cancel keeps the credit');
  CL.book(f, 'm1', k(mon, '2026-11-16'), NOW + 7 * H, TZ);
  assert.equal(CL.creditsLeft(f, 'm1', today), 5, 'booking again after a late cancel is not charged twice');
  // the class's own cost, a free class, expiry
  CL.saveType(f, { id: f.types[1].id, name: 'Yoga', minutes: 60, cap: 10, cost: 0 });
  assert.equal(CL.timetable(f, { from: '2026-11-23', days: 1, now: NOW, tz: TZ })[0].cost, 0);
  assert.equal(soon.left, 0, 'the yoga seat came out of the pack that runs out first');
  CL.addCredits(f, 'm1', { n: 2, expires: '2026-11-30' }, NOW, TZ);
  assert.equal(CL.creditsLeft(f, 'm1', '2026-12-01'), 5, 'a November pack is gone in December');
  assert.equal(later.left, 5);
  CL.deleteCredits(f, 'm1', soon.id);
  assert.equal(CL.creditsOf(f, 'm1', today).packs.length, 2, 'the deleted one is gone, the other two stay');
  assert.equal(code(() => CL.deleteCredits(f, 'm1', 'nope')), 'invalid');
});

test('class packs: the waiting list costs nothing until it is a seat; someone with no credits is passed over', () => {
  const { f, tue, k } = setup({ useCredits: 1 });
  const key = k(tue, '2026-11-17'), today = '2026-11-16';
  for (const u of ['a', 'b', 'c', 'd']) CL.addCredits(f, u, { n: 1 }, NOW, TZ);
  CL.book(f, 'a', key, NOW, TZ); CL.book(f, 'b', key, NOW, TZ);
  CL.book(f, 'c', key, NOW, TZ); CL.book(f, 'd', key, NOW, TZ);           // c, d wait
  assert.equal(CL.creditsLeft(f, 'c', today), 1, 'waiting costs nothing');
  assert.equal(code(() => CL.book(f, 'e', key, NOW, TZ)), 'credits', 'no credits, no place in line either');
  f.credits.c[0].left = 0;                                               // c spent theirs elsewhere
  const r = CL.cancel(f, 'a', key, NOW, TZ);
  assert.deepEqual(r.moved, ['d'], 'c is passed over, d gets the seat');
  assert.deepEqual(f.sessions[key].waiting.map(w => w.userId), ['c'], 'c stays in line');
  assert.equal(CL.creditsLeft(f, 'd', today), 0);
  // the desk books without credits; the gym calling the class off gives credits back, restoring charges again
  const add = CL.book(f, 'x', key, NOW, TZ, { force: true });
  assert.equal(add.state, 'waiting');
  CL.cancelSession(f, key, NOW, TZ);
  assert.equal(CL.creditsLeft(f, 'b', today), 1);
  CL.cancelSession(f, key, NOW, TZ, { restore: true });
  assert.equal(CL.creditsLeft(f, 'b', today), 0);
  CL.removeFrom(f, key, 'b', NOW, TZ);
  assert.equal(CL.creditsLeft(f, 'b', today), 1, 'taken off by the gym: paid back');
});

test('spots: a member picks one, the waiting list gets the lowest free one, and spots can be swapped', () => {
  const { f, spin, tue, k } = setup();
  CL.saveType(f, { id: spin.id, name: 'Spinning', minutes: 45, cap: 3, room: 'Sala 1', spots: true });
  const key = k(tue, '2026-11-17');
  assert.deepEqual(CL.book(f, 'a', key, NOW, TZ, { spot: 3 }), { state: 'booked', spot: 3 });
  assert.equal(code(() => CL.book(f, 'b', key, NOW, TZ, { spot: 3 })), 'spot');
  assert.equal(code(() => CL.book(f, 'b', key, NOW, TZ, { spot: 9 })), 'bad');
  assert.equal(CL.book(f, 'b', key, NOW, TZ).spot, 1, 'no choice: the lowest free spot');
  assert.equal(CL.moveSpot(f, 'b', key, 2, NOW, TZ), 2);
  assert.equal(code(() => CL.moveSpot(f, 'b', key, 3, NOW, TZ)), 'spot');
  CL.book(f, 'c', key, NOW, TZ); CL.book(f, 'd', key, NOW, TZ);           // c gets 1, d waits
  CL.cancel(f, 'a', key, NOW, TZ);
  assert.equal(f.sessions[key].booked.find(b => b.userId === 'd').spot, 3, 'd moves into the spot a left');
  const s = CL.timetable(f, { from: '2026-11-17', days: 1, now: NOW, tz: TZ, viewer: 'b' })[0];
  assert.equal(s.spots, true);
  assert.deepEqual(s.spotsTaken.sort(), [1, 2, 3]);
  assert.equal(s.mySpot, 2);
  assert.equal(CL.roster(f, key, TZ).booked.find(b => b.userId === 'd').spot, 3);
});

test('standing bookings: every week as soon as it opens; a date given up is not booked again', () => {
  const { f, tue, k } = setup({ openDays: 7 });
  const made = CL.setStanding(f, 'm1', tue.id, true, NOW, TZ);
  assert.deepEqual(made.map(x => [x.key, x.state]), [[k(tue, '2026-11-17'), 'booked']], 'what is open now is booked at once');
  assert.deepEqual(CL.autoBook(f, NOW, TZ), [], 'nothing twice');
  // a week later the next Tuesday opens
  const nextWeek = NOW + 2 * 24 * H;                                     // Wednesday 18th: Tue 24th opens
  assert.deepEqual(CL.autoBook(f, nextWeek, TZ).map(x => x.key), [k(tue, '2026-11-24')]);
  assert.equal(f.sessions[k(tue, '2026-11-24')].booked[0].from, 'standing');
  CL.cancel(f, 'm1', k(tue, '2026-11-24'), nextWeek, TZ);
  assert.deepEqual(CL.autoBook(f, nextWeek + H, TZ), [], 'the date they gave up stays given up');
  assert.equal(CL.timetable(f, { from: '2026-11-24', days: 1, now: nextWeek, tz: TZ, viewer: 'm1' })[0].standing, true);
  // a full class puts them in line; the limit is per member
  CL.book(f, 'x', k(tue, '2026-12-01'), nextWeek + 7 * 24 * H - 12 * H, TZ);
  CL.book(f, 'y', k(tue, '2026-12-01'), nextWeek + 7 * 24 * H - 12 * H, TZ);
  assert.deepEqual(CL.autoBook(f, nextWeek + 7 * 24 * H - 12 * H, TZ).map(x => x.state), ['waiting']);
  CL.setStanding(f, 'm1', tue.id, false, NOW, TZ);
  assert.equal(f.standing.length, 0);
  assert.equal(code(() => CL.setStanding(f, 'm1', 'snope', true, NOW, TZ)), 'invalid');
  // leaving the gym drops standing bookings and packs
  CL.setStanding(f, 'm2', tue.id, true, NOW, TZ); CL.addCredits(f, 'm2', { n: 3 }, NOW, TZ);
  CL.forgetMember(f, 'm2', NOW, TZ);
  assert.equal(f.standing.length, 0); assert.equal(f.credits.m2, undefined);
  // a slot taken off the timetable takes its standing bookings with it
  CL.setStanding(f, 'm3', tue.id, true, NOW, TZ);
  CL.deleteSlot(f, tue.id, NOW, TZ);
  assert.equal(f.standing.length, 0);
});

test('reminders: once, remindHours before, not for a seat booked inside that window', () => {
  const { f, mon, tue, k } = setup({ remindHours: 2 });
  CL.book(f, 'early', k(mon, '2026-11-16'), NOW, TZ);                    // 8 h ahead
  CL.book(f, 'tue', k(tue, '2026-11-17'), NOW, TZ);
  assert.deepEqual(CL.dueReminders(f, NOW, TZ), [], 'too soon');
  const t = NOW + 6.5 * H;                                               // 1.5 h before yoga
  CL.book(f, 'late', k(mon, '2026-11-16'), t, TZ);
  assert.deepEqual(CL.dueReminders(f, t, TZ), [{ userId: 'early', key: k(mon, '2026-11-16') }]);
  assert.deepEqual(CL.dueReminders(f, t + 0.25 * H, TZ), [], 'once only');
  CL.setRules(f, { remindHours: 0 });
  assert.deepEqual(CL.dueReminders(f, NOW + 19.5 * H, TZ), [], 'off');
});

test('an unlimited pack pays for any class until it expires, and never runs down', () => {
  const { f, tue, mon, k } = setup({ useCredits: 1 });
  const today = '2026-11-16';
  const plan = CL.addCredits(f, 'm1', { unlimited: true, expires: '2026-11-30', note: 'Plan mensual' }, NOW, TZ);
  const ten = CL.addCredits(f, 'm1', { n: 10 }, NOW, TZ);
  assert.equal(plan.unlimited, true);
  assert.equal(CL.hasUnlimited(f, 'm1', today), true);
  CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  CL.book(f, 'm1', k(mon, '2026-11-16'), NOW, TZ);
  assert.equal(ten.left, 10, 'the unlimited plan pays first; the 10-pack is untouched');
  CL.cancel(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  assert.equal(ten.left, 10, 'giving the seat back changes nothing');
  const c = CL.creditsOf(f, 'm1', today);
  assert.equal(c.unlimited, true); assert.equal(c.unlimitedUntil, '2026-11-30'); assert.equal(c.left, 10);
  // after it expires, the counted packs take over
  assert.equal(CL.hasUnlimited(f, 'm1', '2026-12-01'), false);
  // an unlimited plan with nothing else: the waiting list is open to them too
  CL.addCredits(f, 'm2', { unlimited: true }, NOW, TZ);
  CL.book(f, 'a', k(tue, '2026-11-17'), NOW, TZ, { force: true }); CL.book(f, 'b', k(tue, '2026-11-17'), NOW, TZ, { force: true });
  assert.equal(CL.book(f, 'm2', k(tue, '2026-11-17'), NOW, TZ).state, 'waiting');
  CL.prune(f, '2027-06-01');
  assert.ok(f.credits.m2?.some(x => x.unlimited), 'an unlimited plan without an end date is not pruned away');
});

/* ---------- audit run 2 (Dec 2026) ---------- */

test('moving a slot to another day refunds and drops the sessions it no longer runs, and says who', () => {
  const { f, tue, spin, k } = setup({ useCredits: 1 });
  CL.addCredits(f, 'm1', { n: 3 }, NOW, TZ, 'owner');
  CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  CL.book(f, 'm2', k(tue, '2026-11-17'), NOW, TZ, { force: true });
  CL.book(f, 'm3', k(tue, '2026-11-17'), NOW, TZ, { force: true });           // waiting
  assert.equal(CL.creditsLeft(f, 'm1', '2026-11-16'), 2);
  const told = [];
  CL.saveSlot(f, { id: tue.id, typeId: spin.id, weekday: 4, time: '07:00', instructorId: 'ana' }, isStaff, '2026-11-01', { now: NOW, tz: TZ, told });
  assert.equal(f.sessions[k(tue, '2026-11-17')], undefined, 'the Tuesday session is gone');
  assert.equal(CL.creditsLeft(f, 'm1', '2026-11-16'), 3, 'and its credit came back');
  assert.deepEqual(told.map(x => x.userId).sort(), ['m1', 'm2', 'm3']);
  assert.equal(tue.dropped, undefined, 'nothing extra stored on the slot');
});

test('a changed time drops the old sessions; an edit that keeps day and time keeps them', () => {
  const { f, tue, spin, k } = setup();
  CL.book(f, 'm1', k(tue, '2026-11-17'), NOW, TZ);
  const same = [];
  CL.saveSlot(f, { id: tue.id, typeId: spin.id, weekday: 2, time: '07:00', instructorId: 'luis' }, isStaff, '2026-11-01', { now: NOW, tz: TZ, told: same });
  assert.deepEqual(same, [], 'a new teacher changes nothing for the booking');
  assert.ok(f.sessions[k(tue, '2026-11-17')]);
  const moved = [];
  CL.saveSlot(f, { id: tue.id, typeId: spin.id, weekday: 2, time: '19:00', instructorId: 'luis' }, isStaff, '2026-11-01', { now: NOW, tz: TZ, told: moved });
  assert.deepEqual(moved.map(x => x.userId), ['m1']);
});

test('maxActive also applies to the waiting list and to moving up from it', () => {
  const { f, mon, tue, k } = setup({ maxActive: 1 });
  const key = k(tue, '2026-11-17');
  CL.book(f, 'a', key, NOW, TZ); CL.book(f, 'b', key, NOW, TZ);   // Tuesday is full (2 seats)
  CL.book(f, 'm1', key, NOW, TZ);                                // m1 waits for Tuesday
  CL.book(f, 'm1', k(mon, '2026-11-16'), NOW, TZ);               // and takes a Monday seat: at the limit
  assert.equal(code(() => CL.book(f, 'm2', key, NOW, TZ)), null);
  CL.book(f, 'm2', k(mon, '2026-11-16'), NOW, TZ);
  assert.equal(code(() => CL.book(f, 'm9', k(mon, '2026-11-16'), NOW, TZ)), null);
  // m9 has a Monday seat, so joining Tuesday's line is over the limit
  assert.equal(code(() => CL.book(f, 'm9', key, NOW, TZ)), 'limit');
  const { moved } = CL.cancel(f, 'a', key, NOW, TZ);
  assert.deepEqual(moved, [], 'm1 and m2 are at the limit: passed over, not seated');
  assert.ok(f.sessions[key].waiting.some(w => w.userId === 'm1'), 'and they keep their place');
});

test('a disabled account is not booked by the sweep or moved up from the waiting list', () => {
  const { f, tue, k } = setup();
  const off = new Set(['m2']);
  CL.setAccountCheck(id => !off.has(id));
  try {
    const key = k(tue, '2026-11-17');
    CL.book(f, 'a', key, NOW, TZ); CL.book(f, 'b', key, NOW, TZ);
    CL.book(f, 'm2', key, NOW, TZ); CL.book(f, 'm3', key, NOW, TZ);    // both wait, m2 first
    assert.deepEqual(CL.cancel(f, 'a', key, NOW, TZ).moved, ['m3'], 'm2 is disabled: m3 moves up');
    f.standing.push({ userId: 'm2', slotId: tue.id, at: new Date(NOW).toISOString() });
    assert.equal(CL.autoBook(f, NOW, TZ).filter(x => x.userId === 'm2').length, 0, 'no standing booking for m2');
  } finally { CL.setAccountCheck(null); }
});
