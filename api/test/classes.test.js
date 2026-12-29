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
