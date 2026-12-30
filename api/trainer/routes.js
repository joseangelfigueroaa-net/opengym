/* HTTP surface for trainers and their clients (Trainnery).
 *
 * A factory over server.js's helpers, like coach/routes.js: the db and session live there. Every
 * rule (seats, one trainer per client, who may read whom) is in logic.js, records.js, chat.js,
 * content.js and profile.js; this file only maps requests onto them, does the file I/O, and turns refusals
 * into status codes.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as T from './logic.js';
import * as R from './records.js';
import * as C from './chat.js';
import * as K from './content.js';
import * as A from './assign.js';
import * as P from './profile.js';
import * as SOC from './social.js';
import * as PH from './photos.js';
import * as G from './gym.js';
import * as V from './visits.js';
import * as RT from './retention.js';
import * as AV from './avatars.js';
import * as CL from './classes.js';
import { createResearch } from './research.js';
import { estimateMeal, prefetchMeal } from './nutrition.js';
import { demoClient } from './demo.js';

export function trainerRoutes({ json, readBody, readSession, requireAdmin, getDb, saveDb, readState, writeState, userById, files, dataDir, sendPush }) {
  const signedIn = (req, res) => {
    const user = readSession(req);
    if (!user) json(res, 401, { error: 'not signed in' });
    return user;
  };
  const asTrainer = (req, res) => {
    const user = signedIn(req, res); if (!user) return null;
    if (!T.isTrainer(user)) { json(res, 403, { error: 'this account is not a trainer' }); return null; }
    return user;
  };
  // Each module's error carries the user-facing message; anything else is a real bug and goes to
  // the server's 500 handler, which never echoes it.
  const fail = (res, e) => {
    if (e instanceof T.TrainerError) return json(res, T.HTTP_FOR[e.code] || 400, { error: e.message, code: e.code });
    if (e instanceof G.GymError) return json(res, G.HTTP_FOR[e.code] || 400, { error: e.message, code: e.code });
    if (e instanceof CL.ClassError) return json(res, CL.HTTP_FOR[e.code] || 400, { error: e.message, code: e.code });
    if (e instanceof R.RecordError || e instanceof C.ChatError || e instanceof K.ContentError || e instanceof A.AssignError || e instanceof P.ProfileError || e instanceof SOC.SocialError || e instanceof PH.PhotoError) return json(res, 400, { error: e.message });
    throw e;
  };
  const db = () => G.ensureShape(getDb());
  const NUTRITION_PLAN = 'meals and macros come with the Silver plan or higher';
  const query = (req, k) => new URL(req.url, 'http://x').searchParams.get(k);
  // The trainer's own seats (their plan) and, apart, the gym's clients they train.
  const seats = (trainer, now = Date.now()) => ({
    plan: T.planOf(trainer), limit: T.limitOf(trainer),
    clients: T.personalIdsOf(db(), trainer.id).length,
    open: T.openInvites(db(), trainer.id, now).filter(i => !i.gymId).length,
    gym: T.clientIdsOf(db(), trainer.id).length - T.personalIdsOf(db(), trainer.id).length
  });

  /* ---------- per-user JSON files next to db.json ---------- */
  const safe = id => String(id).replace(/[^a-zA-Z0-9_-]/g, '');
  // through the server's cache and background writer (lib/store.js): validate, then mutate, then store
  const load = name => files.read(name, {});
  const store = (name, obj) => files.write(name, obj);
  const recordsOf = uid => load('records-' + safe(uid) + '.json');
  const chatOf = clientId => load('chat-' + safe(clientId) + '.json');
  const contentOf = trainerId => load('content-' + safe(trainerId) + '.json');
  const assignOf = clientId => load('assign-' + safe(clientId) + '.json');
  // Chat and assignments are filed per client and outlive an unlink, so whatever a trainer reads
  // is cut down to the current pairing: messages since this link was made, assignments they sent.
  const chatSince = (clientId, link) => {
    const file = chatOf(clientId);
    const from = link?.created || '';
    return { ...file, messages: (file.messages || []).filter(m => (m.at || '') >= from) };
  };
  // The trainer's notes on a client carry who wrote them; notes from before that field existed
  // are dropped when the pair unlinks (dropPairData), so an unsigned one is the current trainer's.
  const profileFor = (file, trainerId) => file.profile && (!file.profile.by || file.profile.by === trainerId) ? file.profile : null;
  const dropPairData = clientId => {
    const file = assignOf(clientId);
    if (file.profile) { file.profile = null; store('assign-' + safe(clientId) + '.json', file); }
  };
  const mine = (file, trainerId) => ({ ...file, items: (file.items || []).filter(a => a.by === trainerId) });
  const today = () => new Date().toISOString().slice(0, 10);
  const contentDir = trainerId => path.join(dataDir, 'content', safe(trainerId));
  const loadSocial = ownerId => load('social-' + safe(ownerId) + '.json');
  const photosOf = ownerId => load('photos-' + safe(ownerId) + '.json');
  const photoDir = ownerId => path.join(dataDir, 'photos', safe(ownerId));
  // a client's photos are seen by the client and by the trainer they are linked to
  // (still a trainer: a link left over from before a demotion grants nothing)
  const canPhotos = (user, ownerId) => user.id === ownerId || (T.isTrainer(user) && T.isLinked(db(), user.id, ownerId));

  /** The trainer's own client by id, or a refusal already sent. */
  const ownClient = (req, res, trainer, id) => {
    try { T.assertCanRead(db(), trainer, id); } catch (e) { fail(res, e); return null; }
    const u = userById(id);
    if (!u) { json(res, 404, { error: 'no such client' }); return null; }
    return u;
  };
  // A disabled trainer, or one an admin demoted, trains nobody: no chat, no plan features.
  const trainerOf = user => {
    const link = T.linkOf(db(), user.id);
    const t = link && userById(link.trainerId);
    return t && !t.disabled && T.isTrainer(t) ? t : null;
  };
  const author = (user, role) => ({ id: user.id, role });
  const notify = (uid, title, body, url) => sendPush(uid, { title, body: body.slice(0, 140), tag: 'chat', url }).catch?.(() => {});

  // The gym where this account may do `perm` (the owner may do anything), or a refusal already sent.
  const asGym = (req, res, perm) => {
    const user = signedIn(req, res); if (!user) return null;
    const gym = G.gymFor(db(), user, perm);
    if (!gym) { json(res, 403, { error: 'you cannot do this at the gym' }); return null; }
    return { user, gym };
  };
  // The gym this signed-in account owns, or a refusal already sent.
  const asOwner = (req, res) => {
    const user = signedIn(req, res); if (!user) return null;
    const gym = G.ownedGym(db(), user.id);
    if (!gym) { json(res, 403, { error: 'this account does not own a gym' }); return null; }
    return { user, gym };
  };
  // Attendance and retention history, one file each per gym (visits.js, retention.js).
  const visitsName = gymId => 'visits-' + safe(gymId) + '.json';
  const retentionName = gymId => 'retention-' + safe(gymId) + '.json';
  // the days a member came in to their gym (none when they belong to no gym)
  const visitsFor = uid => { const m = G.memberRow(db(), uid); return m ? V.visitsOf(load(visitsName(m.gymId)), uid) : []; };
  // the member's status plus the words-only progress signal (never their weight or a percentage)
  const memberStatus = uid => {
    const u = userById(uid); if (!u) return null;
    const S = readState(uid), rec = recordsOf(uid);
    const { status } = T.clientSummary(u, { created: '' }, S, rec, Date.now(), visitsFor(uid));
    return { ...status, progress: T.progressSignal(S, rec, status) };
  };
  // the same rule the panel's "Need a look" list uses
  const needsLook = st => !!st && (st.code === 'inactive' || st.code === 'stalled' || st.progress?.trend === 'off_track' || st.progress?.plan === 'behind');
  const dayAgo = n => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
  // The gym's conversation with one person (a member or a trainer). The gym writes as its owner.
  const gymChatName = (gym, uid) => 'gymchat-' + safe(gym.id) + '-' + safe(uid) + '.json';
  const gymChatOf = (gym, uid) => load(gymChatName(gym, uid));
  const inGym = (gym, uid) => !!G.staffRow(db(), gym.id, uid) || G.membersOf(db(), gym.id).some(m => m.userId === uid);
  // The gym's side of the panel adds what only files know: does the member have workouts coming
  // from their trainer (the gym never sends workouts itself), and unread messages to the gym.
  const withFiles = (view, gym) => ({
    ...view,
    members: view.members.map(m => ({ ...m, planned: A.upcoming(assignOf(m.id), today()).length > 0, unread: C.unreadFor(gymChatOf(gym, m.id), gym.ownerId) })),
    trainers: view.trainers.map(x => ({ ...x, unread: x.id === gym.ownerId ? 0 : C.unreadFor(gymChatOf(gym, x.id), gym.ownerId) }))
  });
  // Every look at the panel also brings the retention history up to date (who turned inactive
  // today, who came back), and adds attendance: visits in 30 days and whether they came in today.
  // `day` is the viewer's own calendar day (within a day of the server's), so "today" at the
  // reception desk in Caracas is the same day the member checked in on.
  const gymView = (gym, user, day = today()) => {
    const v = withFiles(G.overview(db(), gym, memberStatus), gym);
    const rf = load(retentionName(gym.id));
    if (RT.track(rf, v.members.map(m => ({ id: m.id, trainerId: m.trainerId, status: m.status })), day)) store(retentionName(gym.id), rf);
    const vf = load(visitsName(gym.id)), since = dayAgo(30);
    const names = Object.fromEntries([...v.members, ...v.trainers].map(x => [x.id, x.name]));
    const rep = RT.report(rf, day.slice(0, 7));
    const owner = gym.ownerId === user?.id;
    // Staff without the "members" permission (e.g. only "assign") get the names they need to
    // hand members out, not their status, progress, attendance or the retention report.
    const perms = owner ? G.STAFF_PERMS : G.staffRow(db(), gym.id, user?.id)?.perms || [];
    if (user && !owner && !perms.includes('members')) return {
      gym: v.gym, invites: [],
      trainers: v.trainers.map(t => ({ id: t.id, name: t.name, avatar: t.avatar, shift: t.shift })),
      members: v.members.map(m => ({ id: m.id, name: m.name, avatar: m.avatar, shift: m.shift, trainerId: m.trainerId, trainerName: m.trainerName })),
      today: { day, present: 0 },
      retention: { month: rep.month, flagged: 0, lost: 0, open: 0, recovered: [] },
      me: { owner: false, perms }
    };
    return {
      ...v,
      // open invite links are bearer secrets the owner hands out; staff never see them
      invites: owner ? v.invites : [],
      members: v.members.map(m => ({ ...m, visits30: V.countSince(vf, m.id, since), inToday: V.visitsOf(vf, m.id).includes(day) })),
      today: { day, present: V.presentOn(vf, day).filter(id => names[id]).length },
      retention: { month: rep.month, flagged: rep.flagged, lost: rep.lost, open: rep.open.length,
        recovered: rep.recovered.map(r => ({ ...r, name: names[r.userId] || null, trainerName: names[r.trainerId] || null })) },
      me: { owner, perms }
    };
  };

  // The week's summary, as a notification: to the owner, the members who need a look and those
  // recovered this month; to each trainer, their own members who need a look. Spanish unless the
  // person set the app to English.
  const inEnglish = uid => { try { return readState(uid)?.lang === 'en'; } catch { return false; } };
  const firstNames = list => list.slice(0, 3).map(m => String(m.name || '').split(' ')[0]).join(', ') + (list.length > 3 ? '…' : '');
  const gymDigest = (gym, ownerOnly = false) => {
    const v = gymView(gym, null);
    const look = v.members.filter(m => needsLook(m.status));
    const rec = v.retention.recovered.length;
    const en = inEnglish(gym.ownerId);
    const ownerBody = (look.length
      ? (en ? `${look.length} member${look.length === 1 ? '' : 's'} need a look this week: ${firstNames(look)}` : `${look.length} ${look.length === 1 ? 'socio necesita' : 'socios necesitan'} atención esta semana: ${firstNames(look)}`)
      : (en ? 'Nobody needs a look this week' : 'Ningún socio por revisar esta semana'))
      + (rec ? (en ? ` · ${rec} recovered this month` : ` · ${rec} recuperado${rec === 1 ? '' : 's'} este mes`) : '');
    sendPush(gym.ownerId, { title: gym.name, body: ownerBody.slice(0, 160), tag: 'gym-digest', url: '#/gym' })?.catch?.(() => {});
    let trainers = 0;
    if (!ownerOnly) for (const t of v.trainers) {
      if (t.id === gym.ownerId) continue;
      const mine = look.filter(m => m.trainerId === t.id);
      if (!mine.length) continue;
      const te = inEnglish(t.id);
      sendPush(t.id, { title: gym.name, body: (te ? `${mine.length} of your members need a look: ${firstNames(mine)}` : `${mine.length} de tus socios ${mine.length === 1 ? 'necesita' : 'necesitan'} atención: ${firstNames(mine)}`).slice(0, 160), tag: 'gym-digest', url: '#/trainer' })?.catch?.(() => {});
      trainers++;
    }
    return { look: look.length, recovered: rec, trainers };
  };
  /* Group classes (classes.js): one file per gym with the timetable, bookings and waiting lists. */
  const classesName = gymId => 'classes-' + safe(gymId) + '.json';
  const classesOf = gym => CL.ensureShape(load(classesName(gym.id)));
  const saveClasses = (gym, f) => store(classesName(gym.id), f);
  const isGymStaff = gym => uid => !!G.staffRow(db(), gym.id, uid);
  const personOf = uid => { const u = userById(uid); return u ? { name: u.name, avatar: AV.versionOf(u) } : null; };
  // "Spinning · mar 17 nov, 07:00", in the person's language
  const sessionLabel = (f, key, gym, en) => {
    try {
      const r = CL.resolve(f, key, CL.tzOf(gym));
      const d = new Date(r.start).toLocaleDateString(en ? 'en-GB' : 'es-VE', { timeZone: CL.tzOf(gym), weekday: 'short', day: 'numeric', month: 'short' });
      return `${r.type.name} · ${d}, ${r.slot.time}`;
    } catch { return ''; }
  };
  const tellMoved = (gym, f, moved) => {
    for (const { userId, key } of moved) {
      const en = inEnglish(userId), what = sessionLabel(f, key, gym, en);
      sendPush(userId, { title: gym.name, body: (en ? `A seat opened up and it's yours: ${what}` : `Se liberó un cupo y es tuyo: ${what}`).slice(0, 160), tag: 'class-' + key, url: '#/classes' })?.catch?.(() => {});
    }
  };
  const tellOff = (gym, f, key, userIds, reason) => {
    for (const userId of userIds) {
      const en = inEnglish(userId), what = sessionLabel(f, key, gym, en);
      sendPush(userId, { title: gym.name, body: ((en ? `Cancelled: ${what}` : `Clase cancelada: ${what}`) + (reason ? ' · ' + reason : '')).slice(0, 160), tag: 'class-' + key, url: '#/classes' })?.catch?.(() => {});
    }
  };
  // A standing booking went through on its own; or the class is about to start.
  const tellBooked = (gym, f, made) => {
    for (const { userId, key, state, position } of made) {
      const en = inEnglish(userId), what = sessionLabel(f, key, gym, en);
      const body = state === 'booked' ? (en ? `Booked for you: ${what}` : `Te reservamos: ${what}`)
        : (en ? `${what} is full: you are number ${position} on the waiting list` : `${what} está llena: eres el número ${position} en la lista de espera`);
      sendPush(userId, { title: gym.name, body: body.slice(0, 160), tag: 'class-' + key, url: '#/classes' })?.catch?.(() => {});
    }
  };
  const tellSoon = (gym, f, due) => {
    for (const { userId, key } of due) {
      const en = inEnglish(userId);
      let room = ''; try { room = CL.resolve(f, key, CL.tzOf(gym)).room; } catch { /* gone */ }
      const what = sessionLabel(f, key, gym, en) + (room ? ' · ' + room : '');
      sendPush(userId, { title: gym.name, body: (en ? `Your class is coming up: ${what}` : `Tu clase se acerca: ${what}`).slice(0, 160), tag: 'class-' + key, url: '#/classes' })?.catch?.(() => {});
    }
  };
  // A disabled account is never booked into or moved up a class (its standing bookings wait).
  CL.setAccountCheck(uid => { const u = userById(uid); return !!u && !u.disabled; });
  // Every sweep: standing bookings for what just opened, and reminders for what starts soon.
  const classSweep = gym => {
    const cf = load(classesName(gym.id));
    if (!cf.slots?.length) return;
    CL.ensureShape(cf);
    const now = Date.now(), tz = CL.tzOf(gym);
    const made = CL.autoBook(cf, now, tz), due = CL.dueReminders(cf, now, tz);
    if (!made.length && !due.length) return;
    store(classesName(gym.id), cf);
    tellBooked(gym, cf, made); tellSoon(gym, cf, due);
  };
  // The gym a person books classes at: members only (staff teach, they don't book).
  const memberGym = user => { const m = G.memberRow(db(), user.id); return m ? G.gymById(db(), m.gymId) : null; };
  // Anyone at the gym (owner, staff, member) may read its timetable.
  const anyGym = user => gymOf(user);
  // Who may see one session's list and mark attendance: whoever runs classes, and its own teacher.
  const asClassRunner = (req, res, key) => {
    const user = signedIn(req, res); if (!user) return null;
    const gym = gymOf(user);
    if (!gym) { json(res, 403, { error: 'you cannot do this at the gym' }); return null; }
    const f = classesOf(gym);
    let r = null;
    if (key) { try { r = CL.resolve(f, key, CL.tzOf(gym)); } catch (e) { fail(res, e); return null; } }
    const runs = !!G.gymFor(db(), user, 'classes');
    if (!runs && !(r && r.instructorId === user.id)) { json(res, 403, { error: 'you cannot do this at the gym' }); return null; }
    return { user, gym, f, r, runs };
  };
  const classSetup = (gym, f) => ({
    tz: CL.tzOf(gym), rules: f.rules, types: f.types, slots: f.slots,
    staff: G.staffOf(db(), gym.id).map(s => ({ id: s.userId, ...(personOf(s.userId) || { name: '?' }) }))
  });
  // Once a day per gym, the retention history moves on even if nobody opens the panel; on
  // Mondays from 13:00 UTC (9:00 in Caracas) the week's summary goes out, once.
  const gymSweep = () => {
    const now = new Date(), day = now.toISOString().slice(0, 10);
    for (const gym of db().gyms || []) {
      try {
        if (gym.retentionDay !== day) {
          gymView(gym, null); gym.retentionDay = day; saveDb();
          const cf = load(classesName(gym.id)); if (cf.sessions && CL.prune(cf, day)) store(classesName(gym.id), cf);
        }
        if (now.getUTCDay() === 1 && now.getUTCHours() >= 13 && gym.digestDay !== day) { gym.digestDay = day; saveDb(); gymDigest(gym); }
      } catch (e) { console.error('gym sweep skipped', gym.id, e.message); }
      try { classSweep(gym); } catch (e) { console.error('class sweep skipped', gym.id, e.message); }
    }
  };
  setTimeout(gymSweep, 60000).unref?.();
  setInterval(gymSweep, 15 * 60000).unref?.();
  // Science news from PubMed: checked every hour, each topic refreshed at most every 12 hours.
  const research = createResearch({ read: () => load('research.json'), write: st => store('research.json', st) });
  if (process.env.NODE_ENV !== 'test' && !process.env.NO_RESEARCH_FETCH) {
    setTimeout(() => research.refresh(), 2 * 60000).unref?.();
    setInterval(() => research.refresh(), 3600000).unref?.();
  }
  // A gym's posts live like a trainer's, filed under the gym's id; each one says who wrote it.
  const gymOf = user => { const r = G.roleOf(db(), user); return r ? G.gymById(db(), r.id) : null; };
  const sendImage = (res, file, type) => fs.promises.stat(file).then(st => {
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }, () => json(res, 404, { error: 'not found' }));
  const canSeeGymContent = (user, gym) => {
    const r = G.roleOf(db(), user);
    return !!r && r.id === gym.id && (r.role !== 'member' || (r.perms || []).includes('content'));
  };
  const authorOf = (post, owner) => {
    if (post.gym) { const g = G.gymById(db(), owner); const by = userById(post.by); return by && g && by.id !== g.ownerId ? { kind: 'trainer', name: by.name, gym: g.name } : { kind: 'gym', name: g?.name || '' }; }
    const by = userById(owner); return { kind: 'trainer', name: by?.name || '' };
  };
  const withAuthor = (post, owner) => ({ ...K.publicPost(post), source: owner, author: authorOf(post, owner), by: post.by || owner });

  return {
    /* ------------------------------ profile photos and gym logos ------------------------------ */

    // Your own profile photo: anyone signed in, trainer, client or gym owner.
    'POST /api/me/avatar': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      try {
        const { type, bytes } = AV.cleanImage(body.file);
        await fs.promises.mkdir(path.join(dataDir, 'avatars'), { recursive: true });
        await fs.promises.writeFile(path.join(dataDir, 'avatars', safe(user.id)), bytes);
        user.avatar = { v: Date.now().toString(36), type };
        saveDb();
        json(res, 200, { avatar: user.avatar.v });
      } catch (e) { if (e instanceof AV.ImageError) return json(res, 400, { error: e.message }); throw e; }
    },
    'POST /api/me/avatar/delete': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      await fs.promises.rm(path.join(dataDir, 'avatars', safe(user.id)), { force: true });
      delete user.avatar; saveDb();
      json(res, 200, { avatar: null });
    },
    // Photos and logos are seen by anyone signed in; the version in the URL makes them cacheable for good.
    'GET /api/avatar': async (req, res) => {
      if (!signedIn(req, res)) return;
      const u = userById(String(query(req, 'id') || ''));
      if (!u || !u.avatar) return json(res, 404, { error: 'not found' });
      sendImage(res, path.join(dataDir, 'avatars', safe(u.id)), u.avatar.type);
    },
    // The gym's logo: only its owner changes it.
    'POST /api/gym/logo': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = G.roleOf(db(), user)?.role === 'owner' ? gymOf(user) : null;
      if (!gym) return json(res, 403, { error: 'only the gym owner can change its logo' });
      const body = await readBody(req);
      try {
        const { type, bytes } = AV.cleanImage(body.file);
        await fs.promises.mkdir(path.join(dataDir, 'gymlogos'), { recursive: true });
        await fs.promises.writeFile(path.join(dataDir, 'gymlogos', safe(gym.id)), bytes);
        gym.logo = { v: Date.now().toString(36), type };
        saveDb();
        json(res, 200, { logo: gym.logo.v });
      } catch (e) { if (e instanceof AV.ImageError) return json(res, 400, { error: e.message }); throw e; }
    },
    'POST /api/gym/logo/delete': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = G.roleOf(db(), user)?.role === 'owner' ? gymOf(user) : null;
      if (!gym) return json(res, 403, { error: 'only the gym owner can change its logo' });
      await fs.promises.rm(path.join(dataDir, 'gymlogos', safe(gym.id)), { force: true });
      delete gym.logo; saveDb();
      json(res, 200, { logo: null });
    },
    'GET /api/gym/logo': async (req, res) => {
      if (!signedIn(req, res)) return;
      const gym = G.gymById(db(), String(query(req, 'id') || ''));
      if (!gym || !gym.logo) return json(res, 404, { error: 'not found' });
      sendImage(res, path.join(dataDir, 'gymlogos', safe(gym.id)), gym.logo.type);
    },

    /* ------------------------------ science news ------------------------------ */

    // New peer-reviewed papers by topic, for trainers and gym owners (trainer/research.js).
    'GET /api/research': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      if (!T.isTrainer(user) && G.roleOf(db(), user)?.role !== 'owner') { json(res, 403, { error: 'for trainers' }); return; }
      json(res, 200, research.feed(query(req, 'topic')));
    },

    /* ------------------------------ trainer ------------------------------ */

    /* ------------------------------ profile ------------------------------ */

    // The trainer's own profile, as their clients will see it (GET /api/me/trainer).
    'GET /api/trainer/profile': async (req, res) => {
      const user = asTrainer(req, res); if (!user) return;
      json(res, 200, { profile: P.publicProfile(user) });
    },

    'POST /api/trainer/profile': async (req, res) => {
      const user = asTrainer(req, res); if (!user) return;
      const body = await readBody(req);
      try {
        user.trainerProfile = P.cleanProfile(body || {});
        saveDb();
        json(res, 200, { profile: P.publicProfile(user) });
      } catch (e) { fail(res, e); }
    },

    'GET /api/trainer/clients': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const now = Date.now();
      const clients = db().links.filter(l => l.trainerId === trainer.id).map(l => {
        const u = userById(l.clientId);
        if (!u) return null;
        // one client's data must never cost the trainer the whole list
        try {
          return { ...T.clientSummary(u, l, readState(u.id), recordsOf(u.id), now, visitsFor(u.id)), unread: C.unreadFor(chatSince(u.id, l), trainer.id) };
        } catch (e) {
          console.error('client summary failed', u.id, e.message);
          return { id: u.id, name: u.name, avatar: AV.versionOf(u), since: l.created, workouts: 0, status: { code: 'new', days: null, last: null }, unread: 0 };
        }
      }).filter(Boolean);
      const staff = db().gymStaff.find(s => s.userId === trainer.id);
      const gym = staff && G.gymById(db(), staff.gymId);
      json(res, 200, { clients, invites: T.openInvites(db(), trainer.id, now).map(i => ({ token: i.token, created: i.created, forGym: !!i.gymId })), seats: seats(trainer, now), inviteDays: T.INVITE_DAYS, gym: gym ? { name: gym.name } : null });
    },

    'GET /api/trainer/client': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const id = query(req, 'id');
      const u = ownClient(req, res, trainer, id); if (!u) return;
      json(res, 200, { client: { ...T.clientDetail(u, T.linkOf(db(), id), readState(id), recordsOf(id)), macroGoal: T.hasFeature(trainer, 'macros') ? profileFor(assignOf(id), trainer.id)?.macros || null : null } });
    },

    'POST /api/trainer/client/records': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const u = ownClient(req, res, trainer, String(body.id || '')); if (!u) return;
      if (body.kind === 'meal' && !T.hasFeature(trainer, 'meals')) return json(res, 403, { error: NUTRITION_PLAN });
      if (body.kind === 'meal') await prefetchMeal(body.v?.text, user.id);
      try {
        const file = recordsOf(u.id);
        const entry = R.addEntry(file, R.makeEntry(body, author(trainer, 'trainer')));
        store('records-' + safe(u.id) + '.json', file);
        json(res, 200, { record: entry });
      } catch (e) { fail(res, e); }
    },

    'POST /api/trainer/client/records/delete': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const u = ownClient(req, res, trainer, String(body.id || '')); if (!u) return;
      try {
        const file = recordsOf(u.id);
        R.removeEntry(file, String(body.record || ''), trainer.id);
        store('records-' + safe(u.id) + '.json', file);
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    'POST /api/trainer/invite': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      try {
        // a trainer at a gym chooses: a client for the gym (the gym pays) or their own (their plan)
        const staff = db().gymStaff.find(s => s.userId === trainer.id);
        if (body.forGym && !staff) return json(res, 400, { error: 'you do not work at a gym' });
        const inv = T.createInvite(db(), trainer, Date.now(), body.forGym ? { gymId: staff.gymId } : {});
        saveDb();
        json(res, 200, { invite: { token: inv.token, created: inv.created }, seats: seats(trainer) });
      } catch (e) { fail(res, e); }
    },

    'POST /api/trainer/invite/revoke': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      try { T.revokeInvite(db(), trainer, String(body.token || '')); saveDb(); json(res, 200, { ok: true, seats: seats(trainer) }); }
      catch (e) { fail(res, e); }
    },

    'POST /api/trainer/client/remove': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      try { T.unlink(db(), trainer.id, String(body.id || '')); dropPairData(String(body.id || '')); saveDb(); json(res, 200, { ok: true, seats: seats(trainer) }); }
      catch (e) { fail(res, e); }
    },

    /* ------------------------------ assigned workouts ------------------------------ */

    'GET /api/trainer/client/assignments': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const u = ownClient(req, res, trainer, query(req, 'id')); if (!u) return;
      const file = assignOf(u.id);
      json(res, 200, { assignments: A.recent(mine(file, trainer.id), today(), 28), profile: profileFor(file, trainer.id) || A.cleanProfile({}) });
    },

    // Sends (or replaces) the workout for one day; the client hears about it by push.
    'POST /api/trainer/client/assign': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const u = ownClient(req, res, trainer, String(body.id || '')); if (!u) return;
      try {
        const file = assignOf(u.id);
        const a = A.upsert(file, A.makeAssignment(body, trainer.id));
        store('assign-' + safe(u.id) + '.json', file);
        const when = a.date === today() ? 'today' : a.date;
        notify(u.id, trainer.name, `${a.name} · ${when}`, '#/home');
        json(res, 200, { assignment: a });
      } catch (e) { fail(res, e); }
    },

    // A plan laid over several days (a training model over a month): all or nothing, one push.
    'POST /api/trainer/client/assign/batch': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const u = ownClient(req, res, trainer, String(body.id || '')); if (!u) return;
      try {
        const list = A.makeBatch(body.items, trainer.id);
        const file = assignOf(u.id);
        for (const a of list) A.upsert(file, a);
        store('assign-' + safe(u.id) + '.json', file);
        notify(u.id, trainer.name, `${list.length} workouts · ${list[0].date} → ${list[list.length - 1].date}`, '#/home');
        json(res, 200, { assignments: list });
      } catch (e) { fail(res, e); }
    },

    // The trainer's notes on what this client's plan is built around (goal, limitations, focus).
    'GET /api/trainer/client/profile': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const u = ownClient(req, res, trainer, query(req, 'id')); if (!u) return;
      json(res, 200, { profile: profileFor(assignOf(u.id), trainer.id) || A.cleanProfile({}) });
    },

    'POST /api/trainer/client/profile': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const u = ownClient(req, res, trainer, String(body.id || '')); if (!u) return;
      const file = assignOf(u.id);
      file.profile = { ...A.cleanProfile(body), by: trainer.id };
      if (!T.hasFeature(trainer, 'macros')) file.profile.macros = null;
      store('assign-' + safe(u.id) + '.json', file);
      json(res, 200, { profile: file.profile });
    },

    'POST /api/trainer/client/assign/delete': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const u = ownClient(req, res, trainer, String(body.id || '')); if (!u) return;
      try {
        const file = assignOf(u.id);
        const id = String(body.assignment || '');
        // a former trainer's items stay on file but are not this trainer's to delete
        if (!(file.items || []).some(a => a.id === id && a.by === trainer.id)) throw new A.AssignError('no such assignment');
        A.remove(file, id);
        store('assign-' + safe(u.id) + '.json', file);
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    // A client's assignments from yesterday on, from whoever trains them now. Ones left by a
    // former trainer stay in the file but are not served.
    'GET /api/assignments': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const tr = trainerOf(user);
      const items = tr ? A.upcoming(assignOf(user.id), today()).filter(a => a.by === tr.id) : [];
      json(res, 200, { assignments: items, trainer: tr ? { id: tr.id, name: tr.name } : null });
    },

    /* ------------------------------ content ------------------------------ */

    'GET /api/trainer/content': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      json(res, 200, { posts: (contentOf(trainer.id).posts || []).map(p => withAuthor(p, trainer.id)).reverse() });
    },

    'POST /api/trainer/content': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      try {
        const file = contentOf(trainer.id);
        file.posts = file.posts || [];
        if (file.posts.length >= K.MAX_POSTS) throw new K.ContentError('content limit reached — delete old posts first');
        const { post, bytes } = K.makePost(body);
        if (bytes) {
          await fs.promises.mkdir(contentDir(trainer.id), { recursive: true });
          await fs.promises.writeFile(path.join(contentDir(trainer.id), post.id), bytes);
        }
        file.posts.push(post);
        store('content-' + safe(trainer.id) + '.json', file);
        // every client hears about it once, by push; the app shows it in their Today tab
        for (const cid of T.clientIdsOf(db(), trainer.id)) notify(cid, trainer.name, post.title, '#/content');
        json(res, 200, { post: K.publicPost(post) });
      } catch (e) { fail(res, e); }
    },

    'POST /api/trainer/content/delete': async (req, res) => {
      const trainer = asTrainer(req, res); if (!trainer) return;
      const body = await readBody(req);
      const file = contentOf(trainer.id);
      const post = (file.posts || []).find(p => p.id === String(body.id || ''));
      if (!post) return json(res, 404, { error: 'no such post' });
      file.posts = file.posts.filter(p => p !== post);
      store('content-' + safe(trainer.id) + '.json', file);
      if (post.file) await fs.promises.rm(path.join(contentDir(trainer.id), post.id), { force: true });
      json(res, 200, { ok: true });
    },

    // A client's view of their trainer's library (a trainer gets their own).
    'GET /api/content': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const owner = T.isTrainer(user) ? user : trainerOf(user);
      const gym = gymOf(user);
      const posts = [
        ...(owner ? (contentOf(owner.id).posts || []).map(p => withAuthor(p, owner.id)) : []),
        ...(gym && canSeeGymContent(user, gym) ? (contentOf(gym.id).posts || []).map(p => withAuthor(p, gym.id)) : [])
      ].sort((a, b) => b.at.localeCompare(a.at));
      json(res, 200, { posts, trainer: owner ? { id: owner.id, name: owner.name } : null, gym: gym ? { id: gym.id, name: gym.name } : null });
    },

    // Files are private: only the trainer who posted them and that trainer's clients, signed in.
    'GET /api/content/file': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const trainerId = query(req, 'trainer'), postId = query(req, 'post');
      const gym = G.gymById(db(), trainerId);   // a gym's file: anyone in the gym who sees its posts
      const allowed = gym ? canSeeGymContent(user, gym) : user.id === trainerId || T.isLinked(db(), trainerId, user.id);
      if (!allowed) return json(res, 403, { error: 'forbidden' });
      const post = (contentOf(trainerId).posts || []).find(p => p.id === postId);
      if (!post || !post.file) return json(res, 404, { error: 'not found' });
      // streamed, not read whole: files run to a few MB and several clients may open one at once
      const file = path.join(contentDir(trainerId), safe(post.id));
      let size;
      try { size = (await fs.promises.stat(file)).size; } catch { return json(res, 404, { error: 'not found' }); }
      res.writeHead(200, {
        'Content-Type': post.file.type, 'Content-Length': size, 'Cache-Control': 'private, max-age=3600',
        'Content-Disposition': `inline; filename="${post.file.name.replace(/[^\w .()-]/g, '_')}"`,
        'X-Content-Type-Options': 'nosniff'   // only images and PDF are accepted (content.js TYPES)
      });
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    },

    /* ------------------------------ chat ------------------------------ */

    // Trainer: ?with=<clientId>. Client: no parameter, the conversation with their trainer.
    // Reading marks the conversation read for the reader.
    'GET /api/chat': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      let clientId, other;
      if (T.isTrainer(user) && query(req, 'with')) {
        other = ownClient(req, res, user, query(req, 'with')); if (!other) return;
        clientId = other.id;
      } else {
        other = trainerOf(user);
        if (!other) return json(res, 404, { error: 'you have no trainer to chat with' });
        clientId = user.id;
      }
      const file = chatOf(clientId);
      const view = chatSince(clientId, T.linkOf(db(), clientId));
      const unread = C.unreadFor(view, user.id);
      if (unread) { C.markRead(file, user.id); store('chat-' + safe(clientId) + '.json', file); }
      json(res, 200, { messages: C.recent(view), me: user.id, other: { id: other.id, name: other.name }, readByOther: (file.read || {})[other.id] || null });
    },

    'POST /api/chat': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      let clientId, other;
      if (T.isTrainer(user) && body.with) {
        other = ownClient(req, res, user, String(body.with)); if (!other) return;
        clientId = other.id;
      } else {
        other = trainerOf(user);
        if (!other) return json(res, 404, { error: 'you have no trainer to chat with' });
        clientId = user.id;
      }
      try {
        const file = chatOf(clientId);
        const msg = C.addMessage(file, user.id, body.text);
        store('chat-' + safe(clientId) + '.json', file);
        notify(other.id, user.name, msg.text, T.isTrainer(other) ? '#/trainer/chat/' + clientId : '#/chat');
        json(res, 200, { message: msg });
      } catch (e) { fail(res, e); }
    },

    // Badge counts: a client's unread from their trainer; a trainer's total across clients.
    'GET /api/chat/unread': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const ids = T.isTrainer(user) ? T.clientIdsOf(db(), user.id) : (trainerOf(user) ? [user.id] : []);
      json(res, 200, { count: ids.reduce((n, id) => n + C.unreadFor(chatSince(id, T.linkOf(db(), id)), user.id), 0) });
    },

    /* ------------------------------ client ------------------------------ */

    // A client's own records (the trainer's entries for them included).
    'GET /api/records': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      // `day` is the client's own today, so the totals match the day they are looking at
      const day = /^\d{4}-\d{2}-\d{2}$/.test(query(req, 'day') || '') ? query(req, 'day') : today();
      const entries = recordsOf(user.id).entries;
      json(res, 200, { records: R.latest(entries, 500), today: R.dayTotals(entries, day) });
    },

    'POST /api/records': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      if (body.kind === 'meal' && !T.hasFeature(trainerOf(user), 'meals')) return json(res, 403, { error: NUTRITION_PLAN });
      if (body.kind === 'meal') await prefetchMeal(body.v?.text, user.id);
      try {
        const file = recordsOf(user.id);
        const entry = R.addEntry(file, R.makeEntry(body, author(user, 'client')));
        store('records-' + safe(user.id) + '.json', file);
        json(res, 200, { record: entry });
      } catch (e) { fail(res, e); }
    },

    'POST /api/records/delete': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      try {
        const file = recordsOf(user.id);
        R.removeEntry(file, String(body.id || ''), user.id);
        store('records-' + safe(user.id) + '.json', file);
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    /* ------------------------------ reactions and comments ------------------------------ */

    // What a meal description comes to, shown while the client types. Saving estimates it again.
    'POST /api/nutrition/estimate': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      // the same plan gate as saving a meal: the client's trainer, or a trainer entering one, needs "meals"
      if (!T.hasFeature(trainerOf(user), 'meals') && !(T.isTrainer(user) && T.hasFeature(user, 'meals'))) return json(res, 403, { error: NUTRITION_PLAN });
      const text = String(body.text || '').slice(0, 300);
      await prefetchMeal(text, user.id);
      json(res, 200, { estimate: estimateMeal(text) });
    },

    // Reactions and comments on one owner's items (default: the signed-in user's own). Anyone
    // linked to the owner may read them.
    'GET /api/social': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const owner = userById(query(req, 'owner') || user.id);
      if (!owner || !SOC.canSee(db(), user.id, owner.id)) return json(res, 404, { error: 'nothing to show' });
      json(res, 200, SOC.summaryFor(loadSocial(owner.id), user.id, owner.id));
    },

    // Toggles this person's reaction on an item: a client's trainer on their workouts and records,
    // a client on the trainer's content.
    'POST /api/social/react': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      const owner = userById(String(body.owner || ''));
      if (!owner || owner.id === user.id || !SOC.canSee(db(), user.id, owner.id)) return json(res, 404, { error: 'nothing to react to' });
      try {
        SOC.checkKey(owner, body.key);
        const file = loadSocial(owner.id);
        const reactions = SOC.react(file, { reactorId: user.id, key: String(body.key), e: String(body.e || '') });
        store('social-' + safe(owner.id) + '.json', file);
        json(res, 200, { reactions });
      } catch (e) { fail(res, e); }
    },

    // A trainer's comment on one of a client's meals.
    'POST /api/social/comment': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      const owner = userById(String(body.owner || ''));
      if (!owner || !T.isTrainer(user) || !T.isLinked(db(), user.id, owner.id)) return json(res, 404, { error: 'nothing to comment on' });
      const meal = (recordsOf(owner.id).entries || []).find(e => e.id === String(body.record || '') && e.kind === 'meal');
      if (!meal) return json(res, 404, { error: 'no such meal' });
      try {
        const file = loadSocial(owner.id);
        const comment = SOC.comment(file, { reactorId: user.id, recordId: meal.id, text: body.text });
        store('social-' + safe(owner.id) + '.json', file);
        notify(owner.id, user.name, comment.text, '#/log');
        json(res, 200, { comment });
      } catch (e) { fail(res, e); }
    },

    'POST /api/social/comment/delete': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      const owner = userById(String(body.owner || ''));
      if (!owner || !SOC.canSee(db(), user.id, owner.id)) return json(res, 404, { error: 'nothing to show' });
      try {
        const file = loadSocial(owner.id);
        SOC.removeComment(file, String(body.id || ''), user.id);
        store('social-' + safe(owner.id) + '.json', file);
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    /* ------------------------------ progress photos ------------------------------ */

    // A client's photos, newest first.
    'GET /api/photos': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const owner = query(req, 'owner') || user.id;
      if (!canPhotos(user, owner)) return json(res, 404, { error: 'nothing to show' });
      json(res, 200, { photos: (photosOf(owner).items || []).map(PH.publicPhoto).reverse() });
    },

    'POST /api/photos': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      try {
        const file = photosOf(user.id);
        file.items = file.items || [];
        if (file.items.length >= PH.MAX_PHOTOS) throw new PH.PhotoError('photo limit reached — delete old ones first');
        const { item, bytes } = PH.makePhoto(body);
        await fs.promises.mkdir(photoDir(user.id), { recursive: true });
        await fs.promises.writeFile(path.join(photoDir(user.id), item.id), bytes);
        file.items.push(item);
        store('photos-' + safe(user.id) + '.json', file);
        json(res, 200, { photo: PH.publicPhoto(item) });
      } catch (e) { fail(res, e); }
    },

    // Files are private: the client and their linked trainer, signed in.
    'GET /api/photos/file': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const owner = query(req, 'owner') || user.id;
      if (!canPhotos(user, owner)) return json(res, 404, { error: 'not found' });
      const item = (photosOf(owner).items || []).find(p => p.id === query(req, 'id'));
      if (!item) return json(res, 404, { error: 'not found' });
      const file = path.join(photoDir(owner), safe(item.id));
      let size;
      try { size = (await fs.promises.stat(file)).size; } catch { return json(res, 404, { error: 'not found' }); }
      res.writeHead(200, {
        'Content-Type': item.type, 'Content-Length': size, 'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      });
      fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    },

    // Only the client removes their own photos.
    'POST /api/photos/delete': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      const file = photosOf(user.id);
      const item = (file.items || []).find(p => p.id === String(body.id || ''));
      if (!item) return json(res, 404, { error: 'no such photo' });
      file.items = file.items.filter(p => p !== item);
      store('photos-' + safe(user.id) + '.json', file);
      await fs.promises.rm(path.join(photoDir(user.id), safe(item.id)), { force: true });
      json(res, 200, { ok: true });
    },

    // Public: the join screen shows whose link it is before anyone signs in. The trainer's name
    // is all it gives away — the token is the secret, not the name behind it.
    'GET /api/invite': async (req, res) => {
      const token = query(req, 'token');
      try { const { trainer, inv } = T.usableInvite(db(), token, Date.now(), readSession(req)); json(res, 200, { trainer: { name: trainer.name }, gym: inv.gymId ? { name: G.gymById(db(), inv.gymId)?.name || '' } : null }); }
      catch (e) { fail(res, e); }
    },

    'POST /api/invite/accept': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      try {
        const { inv } = T.usableInvite(db(), body.token, Date.now(), user);
        const { trainer } = inv.gymId ? G.acceptClientInvite(db(), user, inv) : T.acceptInvite(db(), user, body.token);
        saveDb();
        json(res, 200, { trainer: { name: trainer.name } });
      } catch (e) { fail(res, e); }
    },

    'GET /api/me/trainer': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const link = T.linkOf(db(), user.id);
      const t = link && userById(link.trainerId);
      json(res, 200, { trainer: t ? {
        id: t.id, name: t.name, avatar: AV.versionOf(t), since: link.created, profile: P.publicProfile(t),
        features: T.featuresOf(t), macroGoal: T.hasFeature(t, 'macros') ? profileFor(assignOf(user.id), t.id)?.macros || null : null
      } : null });
    },

    'POST /api/me/trainer/leave': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const link = T.linkOf(db(), user.id);
      if (!link) return json(res, 404, { error: 'you have no trainer' });
      T.unlink(db(), link.trainerId, user.id);
      dropPairData(user.id);
      saveDb();
      json(res, 200, { ok: true });
    },

    /* ------------------------------ gyms ------------------------------ */

    'GET /api/gym': async (req, res) => {
      const o = asGym(req, res, 'members'); if (!o) return;
      json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd'))));
    },

    'POST /api/gym/invite': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      const body = await readBody(req);
      try { const inv = G.createInvite(db(), o.gym, body.kind, Date.now(), { perms: body.perms, trainerId: body.trainer }); saveDb(); json(res, 200, { invite: { token: inv.token, kind: inv.kind, created: inv.created, perms: inv.perms } }); }
      catch (e) { fail(res, e); }
    },

    'POST /api/gym/invite/revoke': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      const body = await readBody(req);
      try { G.revokeInvite(db(), o.gym, String(body.token || '')); saveDb(); json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd')))); }
      catch (e) { fail(res, e); }
    },

    'POST /api/gym/assign': async (req, res) => {
      const o = asGym(req, res, 'assign'); if (!o) return;
      const body = await readBody(req);
      try {
        G.assign(db(), o.gym, String(body.member || ''), String(body.trainer || ''));
        saveDb();
        notify(String(body.member), o.gym.name, `${userById(String(body.trainer))?.name || ''}`, '#/my-trainer');
        json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd'))));
      } catch (e) { fail(res, e); }
    },

    'POST /api/gym/unassign': async (req, res) => {
      const o = asGym(req, res, 'assign'); if (!o) return;
      const body = await readBody(req);
      try { G.unassign(db(), o.gym, String(body.member || '')); saveDb(); json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd')))); }
      catch (e) { fail(res, e); }
    },

    // Spreads every member without a trainer over the trainers with room, shift first.
    'POST /api/gym/auto-assign': async (req, res) => {
      const o = asGym(req, res, 'assign'); if (!o) return;
      try { const r = G.autoAssign(db(), o.gym); saveDb(); json(res, 200, { ...gymView(o.gym, o.user, V.visitDay(query(req, 'd'))), result: r }); }
      catch (e) { fail(res, e); }
    },

    // The owner joins their own staff (no link needed): they train members too.
    'POST /api/gym/staff/self': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      const body = await readBody(req);
      try { G.addOwnerAsStaff(db(), o.gym, o.user, { shift: body.shift }); saveDb(); json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd')))); }
      catch (e) { fail(res, e); }
    },

    // The owner changes what a trainer or a member may do.
    'POST /api/gym/perms': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      const body = await readBody(req);
      try { G.setPerms(db(), o.gym, body.kind === 'trainer' ? 'trainer' : 'member', String(body.id || ''), body.perms); saveDb(); json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd')))); }
      catch (e) { fail(res, e); }
    },

    /* the gym's own posts: by the owner (signed as the gym) or a trainer allowed to publish */
    'GET /api/gym/content': async (req, res) => {
      const o = asGym(req, res, 'content'); if (!o) return;
      json(res, 200, { posts: (contentOf(o.gym.id).posts || []).map(p => withAuthor(p, o.gym.id)).reverse(), gym: { id: o.gym.id, name: o.gym.name } });
    },

    'POST /api/gym/content': async (req, res) => {
      const o = asGym(req, res, 'content'); if (!o) return;
      const body = await readBody(req);
      try {
        const file = contentOf(o.gym.id);
        file.posts = file.posts || [];
        if (file.posts.length >= K.MAX_POSTS) throw new K.ContentError('content limit reached — delete old posts first');
        const { post, bytes } = K.makePost(body);
        post.by = o.user.id; post.gym = true;
        if (bytes) {
          await fs.promises.mkdir(contentDir(o.gym.id), { recursive: true });
          await fs.promises.writeFile(path.join(contentDir(o.gym.id), post.id), bytes);
        }
        file.posts.push(post);
        store('content-' + safe(o.gym.id) + '.json', file);
        const from = authorOf(post, o.gym.id).name;
        for (const m of G.membersOf(db(), o.gym.id)) if ((m.perms || ['content']).includes('content')) notify(m.userId, from, post.title, '#/content');
        json(res, 200, { post: withAuthor(post, o.gym.id) });
      } catch (e) { fail(res, e); }
    },

    // The owner removes any gym post; a trainer only their own.
    'POST /api/gym/content/delete': async (req, res) => {
      const o = asGym(req, res, 'content'); if (!o) return;
      const body = await readBody(req);
      const file = contentOf(o.gym.id);
      const post = (file.posts || []).find(p => p.id === String(body.id || ''));
      if (!post || (o.gym.ownerId !== o.user.id && post.by !== o.user.id)) return json(res, 404, { error: 'no such post' });
      file.posts = file.posts.filter(p => p !== post);
      store('content-' + safe(o.gym.id) + '.json', file);
      if (post.file) await fs.promises.rm(path.join(contentDir(o.gym.id), post.id), { force: true });
      json(res, 200, { ok: true });
    },

    /* the gym's messages: the owner writes to any member or trainer; each of them to the gym */
    'GET /api/gym/chat': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const own = G.ownedGym(db(), user.id);
      let gym, uid, other;
      if (own && query(req, 'with')) {
        gym = own; uid = query(req, 'with');
        const u = userById(uid);
        if (!u || !inGym(gym, uid)) return json(res, 404, { error: 'this person is not at your gym' });
        other = { id: u.id, name: u.name, avatar: AV.versionOf(u) };
      } else {
        gym = gymOf(user); uid = user.id;
        if (!gym || gym.ownerId === user.id) return json(res, 404, { error: 'you have no gym to write to' });
        other = { id: gym.ownerId, name: gym.name };
      }
      const file = gymChatOf(gym, uid);
      if (C.unreadFor(file, user.id)) { C.markRead(file, user.id); store(gymChatName(gym, uid), file); }
      json(res, 200, { messages: C.recent(file), me: user.id, other, readByOther: (file.read || {})[other.id] || null });
    },

    'POST /api/gym/chat': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      const own = G.ownedGym(db(), user.id);
      let gym, uid, to;
      if (own && body.with) {
        gym = own; uid = String(body.with); to = uid;
        if (!userById(uid) || !inGym(gym, uid)) return json(res, 404, { error: 'this person is not at your gym' });
      } else {
        gym = gymOf(user); uid = user.id; to = gym?.ownerId;
        if (!gym || gym.ownerId === user.id) return json(res, 404, { error: 'you have no gym to write to' });
      }
      try {
        const file = gymChatOf(gym, uid);
        const msg = C.addMessage(file, user.id, body.text);
        store(gymChatName(gym, uid), file);
        notify(to, to === gym.ownerId ? user.name : gym.name, msg.text, to === gym.ownerId ? '#/gym/chat/' + uid : '#/gym/chat');
        json(res, 200, { message: msg });
      } catch (e) { fail(res, e); }
    },

    // Badge: the owner's unread across everyone at the gym; anyone else's from the gym.
    'GET /api/gym/chat/unread': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const own = G.ownedGym(db(), user.id);
      if (own) {
        const ids = [...G.staffOf(db(), own.id).map(s => s.userId), ...G.membersOf(db(), own.id).map(m => m.userId)].filter(id => id !== user.id);
        return json(res, 200, { count: ids.reduce((n, id) => n + C.unreadFor(gymChatOf(own, id), user.id), 0) });
      }
      const gym = gymOf(user);
      json(res, 200, { count: gym ? C.unreadFor(gymChatOf(gym, user.id), user.id) : 0 });
    },

    'POST /api/gym/staff/remove': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      const body = await readBody(req);
      try { G.removeStaff(db(), o.gym, String(body.id || '')); saveDb(); }
      catch (e) { return fail(res, e); }
      const cf = classesOf(o.gym); if (CL.forgetInstructor(cf, String(body.id || ''))) saveClasses(o.gym, cf);
      json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd'))));
    },

    'POST /api/gym/shift': async (req, res) => {
      const body = await readBody(req);
      // a trainer's shift is the owner's call; a member's, anyone who assigns
      const o = body.kind === 'trainer' ? asOwner(req, res) : asGym(req, res, 'assign'); if (!o) return;
      try { G.setShift(db(), o.gym, body.kind === 'trainer' ? 'trainer' : 'member', String(body.id || ''), body.shift); saveDb(); json(res, 200, gymView(o.gym, o.user, V.visitDay(query(req, 'd')))); }
      catch (e) { fail(res, e); }
    },

    // Public, like /api/invite: the join screen names the gym before anyone signs in.
    'GET /api/gym/join': async (req, res) => {
      try { const { gym, inv } = G.usableInvite(db(), query(req, 'token'), Date.now(), readSession(req)); json(res, 200, { gym: { name: gym.name }, kind: inv.kind }); }
      catch (e) { fail(res, e); }
    },

    'POST /api/gym/join': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const body = await readBody(req);
      try { const { gym, kind } = G.join(db(), user, body.token, { shift: body.shift }); saveDb(); json(res, 200, { gym: { name: gym.name }, kind }); }
      catch (e) { fail(res, e); }
    },

    'GET /api/me/gym': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      json(res, 200, { gym: G.roleOf(db(), user) });
    },

    'POST /api/me/gym/leave': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const m = G.memberRow(db(), user.id);
      try { G.leave(db(), user.id); saveDb(); }
      catch (e) { return fail(res, e); }
      // their attendance goes with them; an open retention episode closes as "left"
      const vf = load(visitsName(m.gymId)); if (V.forget(vf, user.id)) store(visitsName(m.gymId), vf);
      const rf = load(retentionName(m.gymId)); if (RT.forget(rf, user.id, today())) store(retentionName(m.gymId), rf);
      // their seats in classes still to come go to whoever is waiting
      const g = G.gymById(db(), m.gymId);
      if (g) { const cf = classesOf(g); const moved = CL.forgetMember(cf, user.id, Date.now(), CL.tzOf(g)); saveClasses(g, cf); tellMoved(g, cf, moved); }
      json(res, 200, { ok: true });
    },

    /* ------------------------------ attendance ------------------------------ */

    // A member says they are at the gym ("I'm here"). Once a day; their own calendar day.
    'POST /api/gym/checkin': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const m = G.memberRow(db(), user.id);
      const gym = m && G.gymById(db(), m.gymId);
      if (!gym) return json(res, 404, { error: 'you are not a member of a gym' });
      const body = await readBody(req);
      const day = V.visitDay(body.d);
      const vf = load(visitsName(gym.id));
      const added = V.addVisit(vf, user.id, day);
      if (added) store(visitsName(gym.id), vf);
      json(res, 200, { ok: true, day, already: !added, gym: { name: gym.name } });
    },

    // The member's own view: are they at a gym, and did they already check in today.
    'GET /api/me/gym/visit': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const m = G.memberRow(db(), user.id);
      const gym = m && G.gymById(db(), m.gymId);
      if (!gym) return json(res, 200, { member: false });
      const day = V.visitDay(query(req, 'd'));
      const vf = load(visitsName(gym.id));
      json(res, 200, { member: true, gym: { name: gym.name }, day, inToday: V.visitsOf(vf, user.id).includes(day), visits30: V.countSince(vf, user.id, dayAgo(30)) });
    },

    // Reception marks (or unmarks) that a member came in today. The owner, or staff who see members.
    'POST /api/gym/visit': async (req, res) => {
      const o = asGym(req, res, 'members'); if (!o) return;
      const body = await readBody(req);
      const id = String(body.id || '');
      if (!G.membersOf(db(), o.gym.id).some(m => m.userId === id)) return json(res, 404, { error: 'not a member of this gym' });
      const day = V.visitDay(body.d);
      const vf = load(visitsName(o.gym.id));
      if (body.present === false) { const l = V.visitsOf(vf, id); if (l.includes(day)) { vf.days[id] = l.filter(d => d !== day); store(visitsName(o.gym.id), vf); } }
      else if (V.addVisit(vf, id, day)) store(visitsName(o.gym.id), vf);
      json(res, 200, gymView(o.gym, o.user, day));
    },

    /* ------------------------------ group classes ------------------------------ */

    // The timetable from `from` for `days` days, with the viewer's own seat or place in line.
    'GET /api/classes': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = anyGym(user);
      if (!gym) return json(res, 200, { gym: null, sessions: [] });
      const f = classesOf(gym), tz = CL.tzOf(gym), now = Date.now();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(query(req, 'from') || '') ? query(req, 'from') : CL.dayIn(now, tz);
      const days = Math.min(31, Math.max(1, +query(req, 'days') || 7));
      const member = !!G.memberRow(db(), user.id);
      json(res, 200, {
        gym: { id: gym.id, name: gym.name, tz }, today: CL.dayIn(now, tz), rules: f.rules, member,
        manage: !!G.gymFor(db(), user, 'classes'),
        misses: member ? CL.missesOf(f, user.id, CL.dayIn(now, tz)) : null,
        active: member ? CL.activeCount(f, user.id, now, tz) : 0,
        credits: member && f.rules.useCredits ? CL.creditsOf(f, user.id, CL.dayIn(now, tz)) : null,
        sessions: CL.timetable(f, { from, days, now, tz, viewer: user.id, names: personOf, instructor: query(req, 'mine') ? user.id : null })
      });
    },

    'POST /api/classes/book': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = memberGym(user);
      if (!gym) return json(res, 403, { error: 'only members of the gym can book classes' });
      const body = await readBody(req);
      const f = classesOf(gym);
      try { const r = CL.book(f, user.id, String(body.key || ''), Date.now(), CL.tzOf(gym), { spot: body.spot ?? null }); saveClasses(gym, f); json(res, 200, r); }
      catch (e) { fail(res, e); }
    },

    // Another free spot (bike, mat) in a class the member holds a seat in.
    'POST /api/classes/spot': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = memberGym(user);
      if (!gym) return json(res, 403, { error: 'only members of the gym can book classes' });
      const body = await readBody(req);
      const f = classesOf(gym);
      try { const spot = CL.moveSpot(f, user.id, String(body.key || ''), body.spot, Date.now(), CL.tzOf(gym)); saveClasses(gym, f); json(res, 200, { spot }); }
      catch (e) { fail(res, e); }
    },

    // "Every week": a standing booking for one slot of the timetable, on or off.
    'POST /api/classes/standing': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = memberGym(user);
      if (!gym) return json(res, 403, { error: 'only members of the gym can book classes' });
      const body = await readBody(req);
      const f = classesOf(gym);
      try {
        const made = CL.setStanding(f, user.id, String(body.slotId || ''), !!body.on, Date.now(), CL.tzOf(gym));
        saveClasses(gym, f);
        json(res, 200, { made: made.map(m => ({ key: m.key, state: m.state, position: m.position || null })) });
      } catch (e) { fail(res, e); }
    },

    'POST /api/classes/cancel': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = memberGym(user);
      if (!gym) return json(res, 403, { error: 'only members of the gym can book classes' });
      const body = await readBody(req);
      const f = classesOf(gym), key = String(body.key || '');
      try {
        const r = CL.cancel(f, user.id, key, Date.now(), CL.tzOf(gym));
        saveClasses(gym, f);
        tellMoved(gym, f, r.moved.map(userId => ({ userId, key })));
        json(res, 200, { late: r.late });
      } catch (e) { fail(res, e); }
    },

    // A teacher's public profile, for anyone at the gym: who they are and what they teach.
    'GET /api/gym/instructor': async (req, res) => {
      const user = signedIn(req, res); if (!user) return;
      const gym = anyGym(user), id = String(query(req, 'id') || '');
      const u = gym && G.staffRow(db(), gym.id, id) && userById(id);
      if (!u) return json(res, 404, { error: 'no such instructor' });
      const f = classesOf(gym);
      const teaches = f.slots.filter(s => s.instructorId === id).map(s => ({ name: f.types.find(x => x.id === s.typeId)?.name || '', weekday: s.weekday, time: s.time }))
        .filter(x => x.name).sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.time.localeCompare(b.time));
      json(res, 200, { id: u.id, name: u.name, avatar: AV.versionOf(u), profile: P.publicProfile(u), teaches });
    },

    // What the gym set up: classes, the weekly timetable, the rules, who can teach.
    'GET /api/gym/classes': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      json(res, 200, classSetup(o.gym, classesOf(o.gym)));
    },

    'POST /api/gym/classes/type': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym);
      try {
        CL.saveType(f, body);
        const moved = CL.refill(f, Date.now(), CL.tzOf(o.gym));     // a bigger class lets people in
        saveClasses(o.gym, f); tellMoved(o.gym, f, moved);
        json(res, 200, classSetup(o.gym, f));
      } catch (e) { fail(res, e); }
    },

    'POST /api/gym/classes/type/delete': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym);
      try { CL.deleteType(f, String(body.id || '')); saveClasses(o.gym, f); json(res, 200, classSetup(o.gym, f)); }
      catch (e) { fail(res, e); }
    },

    'POST /api/gym/classes/slot': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym), tz = CL.tzOf(o.gym);
      try {
        const before = JSON.parse(JSON.stringify(f)), told = [];   // to name sessions the edit drops
        const slot = CL.saveSlot(f, body, isGymStaff(o.gym), CL.dayIn(Date.now(), tz), { now: Date.now(), tz, told });
        const moved = CL.refill(f, Date.now(), tz);
        saveClasses(o.gym, f); tellMoved(o.gym, f, moved);
        // a changed day or time: whoever had one of the sessions it no longer runs gets their credit back and is told
        for (const { userId, date } of told) {
          const en = inEnglish(userId), what = sessionLabel(before, slot.id + '@' + date, o.gym, en);
          sendPush(userId, { title: o.gym.name, body: (en ? `Cancelled (timetable changed): ${what}` : `Clase cancelada (cambio de horario): ${what}`).slice(0, 160), tag: 'class-' + slot.id + '@' + date, url: '#/classes' })?.catch?.(() => {});
        }
        json(res, 200, classSetup(o.gym, f));
      } catch (e) { fail(res, e); }
    },

    // Off the timetable: whoever held a seat or waited for one still to come is told.
    'POST /api/gym/classes/slot/delete': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym), tz = CL.tzOf(o.gym);
      try {
        const id = String(body.id || '');
        const before = JSON.parse(JSON.stringify(f));           // to name the sessions once they are gone
        const told = CL.deleteSlot(f, id, Date.now(), tz);
        saveClasses(o.gym, f);
        for (const { userId, date } of told) {
          const en = inEnglish(userId), what = sessionLabel(before, id + '@' + date, o.gym, en);
          sendPush(userId, { title: o.gym.name, body: (en ? `Cancelled: ${what}` : `Clase cancelada: ${what}`).slice(0, 160), tag: 'class-' + id + '@' + date, url: '#/classes' })?.catch?.(() => {});
        }
        json(res, 200, classSetup(o.gym, f));
      } catch (e) { fail(res, e); }
    },

    'POST /api/gym/classes/rules': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym);
      try { CL.setRules(f, body); saveClasses(o.gym, f); json(res, 200, classSetup(o.gym, f)); }
      catch (e) { fail(res, e); }
    },

    // One session's list: seats in booking order, then the waiting list, with each person's misses.
    'GET /api/gym/classes/roster': async (req, res) => {
      const key = query(req, 'key');
      const o = asClassRunner(req, res, key); if (!o) return;
      const day = CL.dayIn(Date.now(), CL.tzOf(o.gym));
      const who = uid => ({ id: uid, ...(personOf(uid) || { name: '?' }), misses: CL.missesOf(o.f, uid, day), ...(o.f.rules.useCredits ? { credits: CL.creditsLeft(o.f, uid, day), unlimited: CL.hasUnlimited(o.f, uid, day) } : {}) });
      const ro = CL.roster(o.f, key, CL.tzOf(o.gym));
      const [s] = CL.timetable(o.f, { from: o.r.date, days: 1, now: Date.now(), tz: CL.tzOf(o.gym), names: personOf }).filter(x => x.key === key);
      json(res, 200, {
        session: s, manage: o.runs,
        booked: ro.booked.map(b => ({ ...who(b.userId), state: b.state, at: b.at, from: b.from, spot: b.spot, unpaid: b.unpaid })),
        waiting: ro.waiting.map(w => ({ ...who(w.userId), at: w.at })),
        members: o.runs ? G.membersOf(db(), o.gym.id).map(m => ({ id: m.userId, name: userById(m.userId)?.name || '?' })) : []
      });
    },

    // Came or didn't. Coming in to a class counts as coming in to the gym that day.
    'POST /api/gym/classes/attend': async (req, res) => {
      const body = await readBody(req);
      const key = String(body.key || '');
      const o = asClassRunner(req, res, key); if (!o) return;
      const id = String(body.id || '');
      try {
        CL.mark(o.f, key, id, String(body.state || ''), CL.tzOf(o.gym));
        saveClasses(o.gym, o.f);
        if (body.state === 'attended' && G.membersOf(db(), o.gym.id).some(m => m.userId === id)) {
          const vf = load(visitsName(o.gym.id)); if (V.addVisit(vf, id, o.r.date)) store(visitsName(o.gym.id), vf);
        }
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    // The desk books a member in (no booking window, no limit; a full class puts them in line).
    'POST /api/gym/classes/add': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const id = String(body.id || ''), key = String(body.key || '');
      if (!G.membersOf(db(), o.gym.id).some(m => m.userId === id)) return json(res, 404, { error: 'not a member of this gym' });
      const f = classesOf(o.gym);
      try { const r = CL.book(f, id, key, Date.now(), CL.tzOf(o.gym), { force: true, by: o.user.id }); saveClasses(o.gym, f); json(res, 200, r); }
      catch (e) { fail(res, e); }
    },

    // The gym takes someone off a class (a seat or the waiting list); never counted as a late cancel.
    'POST /api/gym/classes/remove': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const id = String(body.id || ''), key = String(body.key || '');
      const f = classesOf(o.gym), tz = CL.tzOf(o.gym);
      try {
        const moved = CL.removeFrom(f, key, id, Date.now(), tz);
        saveClasses(o.gym, f); tellMoved(o.gym, f, moved.map(userId => ({ userId, key })));
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    // Calls off one session (with a reason everyone booked hears) or brings it back.
    'POST /api/gym/classes/session/cancel': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym), key = String(body.key || '');
      try {
        const { told, moved } = CL.cancelSession(f, key, Date.now(), CL.tzOf(o.gym), { reason: body.reason, restore: !!body.restore });
        saveClasses(o.gym, f);
        tellOff(o.gym, f, key, told, String(body.reason || '').trim().slice(0, 140));
        tellMoved(o.gym, f, moved.map(userId => ({ userId, key })));
        json(res, 200, { ok: true });
      } catch (e) { fail(res, e); }
    },

    // Someone else teaches this one session.
    'POST /api/gym/classes/session/instructor': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const f = classesOf(o.gym);
      try { CL.setSessionInstructor(f, String(body.key || ''), body.id ? String(body.id) : null, isGymStaff(o.gym), CL.tzOf(o.gym)); saveClasses(o.gym, f); json(res, 200, { ok: true }); }
      catch (e) { fail(res, e); }
    },

    // Class packs: every member's balance, or one member's packs (?id=).
    'GET /api/gym/classes/credits': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const f = classesOf(o.gym), day = CL.dayIn(Date.now(), CL.tzOf(o.gym));
      const id = String(query(req, 'id') || '');
      if (id) {
        if (!G.membersOf(db(), o.gym.id).some(m => m.userId === id)) return json(res, 404, { error: 'not a member of this gym' });
        return json(res, 200, { id, ...(personOf(id) || { name: '?' }), ...CL.creditsOf(f, id, day) });
      }
      json(res, 200, { useCredits: !!f.rules.useCredits, members: G.membersOf(db(), o.gym.id).map(m => ({ id: m.userId, ...(personOf(m.userId) || { name: '?' }), left: CL.creditsLeft(f, m.userId, day), unlimited: CL.hasUnlimited(f, m.userId, day) }))
        .sort((a, b) => a.name.localeCompare(b.name)) });
    },

    // The desk loads a pack it sold (nothing is charged in the app), or takes one away.
    'POST /api/gym/classes/credits': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const id = String(body.id || '');
      if (!G.membersOf(db(), o.gym.id).some(m => m.userId === id)) return json(res, 404, { error: 'not a member of this gym' });
      const f = classesOf(o.gym), tz = CL.tzOf(o.gym);
      try {
        const k = CL.addCredits(f, id, body, Date.now(), tz, o.user.id);
        const moved = CL.refill(f, Date.now(), tz);          // someone passed over in line can now pay
        saveClasses(o.gym, f); tellMoved(o.gym, f, moved);
        const en = inEnglish(id);
        sendPush(id, { title: o.gym.name, body: k.unlimited ? (en ? 'You now have unlimited classes' + (k.expires ? ' until ' + k.expires : '') : 'Ahora tienes clases ilimitadas' + (k.expires ? ' hasta el ' + k.expires.split('-').reverse().join('/') : ''))
          : (en ? `${k.n} class credits added to your account` : `Se cargaron ${k.n} créditos de clases a tu cuenta`), tag: 'credits', url: '#/classes' })?.catch?.(() => {});
        json(res, 200, CL.creditsOf(f, id, CL.dayIn(Date.now(), tz)));
      } catch (e) { fail(res, e); }
    },
    'POST /api/gym/classes/credits/delete': async (req, res) => {
      const o = asGym(req, res, 'classes'); if (!o) return;
      const body = await readBody(req);
      const id = String(body.id || '');
      const f = classesOf(o.gym);
      try { CL.deleteCredits(f, id, String(body.pack || '')); saveClasses(o.gym, f); json(res, 200, CL.creditsOf(f, id, CL.dayIn(Date.now(), CL.tzOf(o.gym)))); }
      catch (e) { fail(res, e); }
    },

    /* ------------------------------ owner tools ------------------------------ */

    // Every member as a spreadsheet: names, trainers, status in words, attendance. No body data.
    'GET /api/gym/export.csv': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      const v = gymView(o.gym, o.user, V.visitDay(query(req, 'd')));
      const SHIFT = { morning: 'Mañana', afternoon: 'Tarde', evening: 'Noche' };
      const STATUS = s => !s || s.code === 'new' ? 'Sin actividad aún' : s.code === 'inactive' ? `${s.days} días sin actividad` : s.code === 'stalled' ? 'Peso estancado' : 'Al día';
      const TREND = { advancing: 'Avanza hacia su meta', off_track: 'Se aleja de su meta', stalled: 'Estancado', inactive: 'Sin actividad' };
      const PLAN = { on_plan: 'Cumple su plan', behind: 'No cumple su plan' };
      // a cell a spreadsheet would run as a formula starts with a quote instead
      const cell = x => { let s = String(x ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const rows = [['Nombre', 'Turno', 'Entrenador', 'Socio desde', 'Estado', 'Última actividad', 'Entradas en 30 días', 'Progreso', 'Plan', 'Entrenos asignados', 'Por revisar']]
        .concat(v.members.map(m => [m.name, SHIFT[m.shift] || '', m.trainerName || (m.outside ? 'Entrenador externo' : 'Sin entrenador'), String(m.since || '').slice(0, 10),
          STATUS(m.status), m.status?.last || '', m.visits30, TREND[m.status?.progress?.trend] || '', PLAN[m.status?.progress?.plan] || '', m.planned ? 'Sí' : 'No', needsLook(m.status) ? 'Sí' : 'No']));
      const csv = '\ufeff' + rows.map(r => r.map(cell).join(';')).join('\r\n') + '\r\n';
      const slug = String(o.gym.name).normalize('NFD').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'gimnasio';
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="socios-${slug}-${today()}.csv"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(csv);
    },

    // Sends the week's summary to the owner now, to see what it looks like.
    'POST /api/gym/digest/test': async (req, res) => {
      const o = asOwner(req, res); if (!o) return;
      json(res, 200, { ok: true, ...gymDigest(o.gym, true) });
    },

    // Makes an account a gym owner on a plan, renames the gym, or (plan: null) closes it.
    'POST /api/admin/user/gym': async (req, res) => {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const u = userById(body.id);
      if (!u) return json(res, 404, { error: 'no such user' });
      try { const g = G.setGym(db(), u, { name: body.name, plan: body.plan || null, brand: body.brand }); saveDb(); json(res, 200, { ok: true, gym: g ? { id: g.id, name: g.name, plan: g.plan, brand: g.brand || null } : null }); }
      catch (e) { fail(res, e); }
    },

    /* ------------------------------ admin ------------------------------ */

    // Creates a demo client (no passkey, sample data) linked to a trainer, so the trainer can
    // see a filled-in client file. Takes one of the trainer's seats like any client.
    'POST /api/admin/demo-client': async (req, res) => {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const trainer = userById(body.trainerId);
      if (!trainer) return json(res, 404, { error: 'no such user' });
      if (!T.isTrainer(trainer)) return json(res, 400, { error: 'this account is not a trainer' });
      if (T.seatsUsed(db(), trainer.id) >= T.limitOf(trainer)) return json(res, 409, { error: 'this trainer has no free seats right now' });
      const { user, state, entries } = demoClient(String(body.name || '').trim().slice(0, 40) || undefined);
      db().users.push(user);
      db().links.push({ trainerId: trainer.id, clientId: user.id, created: user.created });
      writeState(user.id, state);
      store('records-' + safe(user.id) + '.json', { entries });
      saveDb();
      json(res, 200, { client: { id: user.id, name: user.name } });
    },

    // Makes an account a trainer on a plan, changes the plan, or (plan: null) takes the role away.
    // Taking it away keeps the links: the clients reappear if the role comes back.
    'POST /api/admin/user/trainer': async (req, res) => {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const u = userById(body.id);
      if (!u) return json(res, 404, { error: 'no such user' });
      try { T.setTrainer(u, body.plan || null); saveDb(); json(res, 200, { ok: true, id: u.id, trainer: u.trainer || null }); }
      catch (e) { fail(res, e); }
    }
  };
}
