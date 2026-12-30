import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { fmtDate, todayISO } from '../lib/format.js'
import { t, dateLocale } from '../lib/i18n.js'
import { SHIFTS, shiftLabel, shareGymLink, GYM_PLAN } from '../lib/gym.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { LogoMark } from '../components/Logo.jsx'
import Avatar, { GymLogo } from '../components/Avatar.jsx'
import { MOBILE, shareExport } from '../lib/mobile.js'
import { Button, SearchField, Segmented, Switch } from '../components/ui.jsx'

// A gym's panel: the trainers on staff and how loaded each one is, the members and who trains
// them, the members nobody trains yet, and the links that bring people in. The owner sees all of
// it; a trainer sees it if the gym gave them "members", and assigns if it gave them "assign".
// Activity and a progress signal in words, never body data: weights, measurements, meals and
// photos stay between a member and their trainer (api/trainer/gym.js, progressSignal).

// the panel's answer counts "at the gym today" on the viewer's own day, like the GET that loaded it
const post = (url, body) => api(url + (url.includes('?') ? '&' : '?') + 'd=' + todayISO(), { method: 'POST', body: JSON.stringify(body || {}) })
const FILTERS = [['all', 'All'], ['unassigned', 'No trainer'], ['attention', 'Need a look']]
const needsLook = m => m.status?.code === 'inactive' || m.status?.code === 'stalled'
  || m.status?.progress?.trend === 'off_track' || m.status?.progress?.plan === 'behind'
// The progress signal as tags. Inactive and stalled already show as the status tag.
const TRENDS = { advancing: ['ok', 'Moving toward their goal'], off_track: ['warn', 'Moving away from their goal'] }
const PLANS = { on_plan: ['ok', 'Keeps to their plan'], behind: ['warn', 'Not keeping to their plan'] }
// in the list, only what needs a look; someone inactive is already flagged, so their plan isn't repeated
// The one thing to know about a member in the list: their most urgent problem, or nothing at
// all when they are fine. The member sheet shows the rest.
const issueOf = m => {
  const s = m.status, p = s?.progress
  if (s?.code === 'inactive') return ['bad', t('{0} days without activity', s.days)]
  if (m.trainerId && !m.planned) return ['warn', t('No workouts')]
  if (p?.trend === 'off_track') return ['warn', t('Moving away from their goal')]
  if (p?.plan === 'behind') return ['warn', t('Not keeping to their plan')]
  if (s?.code === 'stalled') return ['warn', t('Weight stalled')]
  if (!s || s.code === 'new') return ['', t('No activity yet')]
  return null
}
const progressTags = (p, all) => [p?.trend && TRENDS[p.trend], p?.plan && (all || (p.plan === 'behind' && p.trend !== 'inactive')) && PLANS[p.plan]].filter(Boolean)
// What each permission lets a person do, as the invite and the settings sheet say it.
const STAFF_PERMS = [
  ['members', 'See every member and their activity'],
  ['assign', 'Assign and move members between trainers'],
  ['content', 'Publish content for the whole gym'],
  ['classes', 'Run the group classes: timetable, lists and attendance']
]
const MEMBER_PERMS = [['content', 'See the gym’s content']]
const permText = (kind, perms) => {
  const list = (kind === 'trainer' ? STAFF_PERMS : MEMBER_PERMS).filter(([k]) => perms.includes(k)).map(([, l]) => t(l))
  return list.length ? list.join(' · ') : kind === 'trainer' ? t('Only their own clients') : t('No extra permissions')
}
const toggle = (list, k, on) => on ? [...new Set([...list, k])] : list.filter(x => x !== k)

function PermList({ kind, perms, onChange, disabled }) {
  return <div className="card" style={{ padding: '4px 14px' }}>
    {(kind === 'trainer' ? STAFF_PERMS : MEMBER_PERMS).map(([k, label], n) => <div key={k} className="row between" style={{ gap: 12, padding: '10px 0', borderTop: n ? '1px solid var(--sep)' : 'none' }}>
      <span className="small">{t(label)}</span>
      <Switch checked={perms.includes(k)} disabled={disabled} onChange={on => onChange(toggle(perms, k, on))} />
    </div>)}
  </div>
}

// The invite, set up before it is sent: who it is for and what they may do once they join.
function InviteSheet({ kind: start, d, close, onCreate }) {
  const [kind, setKind] = useState(start)
  const [perms, setPerms] = useState(start === 'trainer' ? [] : ['content'])
  const [trainer, setTrainer] = useState('')
  const pick = k => { setKind(k); setPerms(k === 'trainer' ? [] : ['content']) }
  return <>
    <h3>{t('New invite')}</h3>
    <Segmented options={[{ value: 'trainer', label: t('Trainer') }, { value: 'member', label: t('Member') }]} value={kind} onChange={pick} />
    <div className="dim small" style={{ margin: '8px 0 12px' }}>
      {kind === 'trainer' ? t('A personal link that works once and expires in 14 days.') : t('A link for members, valid for 90 days. Several people can use it.')}
    </div>
    <h4 className="sec" style={{ marginTop: 0 }}>{t('Permissions')}</h4>
    <PermList kind={kind} perms={perms} onChange={setPerms} />
    {kind === 'trainer' && <div className="dim small" style={{ marginTop: 6 }}>{t('Every trainer sees and trains the members assigned to them. You can change permissions later.')}</div>}
    {kind === 'member' && d.trainers.length > 0 && <>
      <h4 className="sec">{t('Trainer on joining')}</h4>
      <div className="chips" style={{ flexWrap: 'wrap' }}>
        {[{ id: '', name: t('The gym assigns later') }, ...d.trainers].map(x => <button key={x.id} className={'chip nocap' + (trainer === x.id ? ' on' : '')} aria-pressed={trainer === x.id} onClick={() => setTrainer(x.id)}>{x.name}</button>)}
      </div>
    </>}
    <Button variant="primary" icon="link" style={{ marginTop: 16 }} onClick={() => onCreate({ kind, perms, trainer: trainer || undefined }, close)}>{t('Create and share the link')}</Button>
  </>
}

// One trainer, for the owner: their shift and their permissions, and the way out of the gym.
function TrainerSheet({ x, d, close, apply, onRemove, navTo }) {
  const [perms, setPerms] = useState(x.perms || [])
  const [shift, setShift] = useState(x.shift || '')
  const isOwner = x.id === d.me?.ownerId
  return <>
    <h3 className="capitalize" dir="auto">{x.name}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('{0} of {1} gym members', x.clients, x.limit)}</div>
    {!isOwner && <Button icon="chat" style={{ marginBottom: 12 }} onClick={() => { close(); navTo('/gym/chat/' + x.id) }}>{x.unread ? (x.unread === 1 ? t('1 new message') : t('{0} new messages', x.unread)) : t('Send a message')}</Button>}
    <div className="small muted" style={{ marginBottom: 6 }}>{t('Shift')}</div>
    <Segmented options={SHIFTS.map(([value, label]) => ({ value, label: t(label) }))} value={shift}
      onChange={v => { setShift(v); apply(post('/api/gym/shift', { kind: 'trainer', id: x.id, shift: v })) }} />
    <h4 className="sec">{t('Permissions')}</h4>
    {isOwner ? <div className="dim small">{t('You own the gym: you can do everything.')}</div>
      : <PermList kind="trainer" perms={perms} onChange={p => { setPerms(p); apply(post('/api/gym/perms', { kind: 'trainer', id: x.id, perms: p })) }} />}
    <Button variant="ghost" style={{ marginTop: 14, color: 'var(--red-ink)' }} onClick={() => { close(); onRemove(x) }}>{t('Remove from the gym')}</Button>
  </>
}

function LoadBar({ n, of }) {
  const pct = of ? Math.min(100, Math.round(n / of * 100)) : 0
  const color = pct >= 90 ? 'var(--red)' : pct >= 70 ? 'var(--orange)' : 'var(--acc)'
  return <div aria-hidden="true" style={{ height: 6, borderRadius: 3, background: 'var(--surface-3)', overflow: 'hidden', marginTop: 6 }}>
    <i style={{ display: 'block', height: '100%', width: pct + '%', background: color, borderRadius: 3 }} />
  </div>
}

// Reception: who came in today. Tap a name to mark or unmark them; the member can also check
// in from their own phone. Attendance is what tells "stopped coming" from "stopped logging".
function ReceptionSheet({ d, apply }) {
  const [q, setQ] = useState('')
  const [list, setList] = useState(d.members)
  const ql = q.trim().toLowerCase()
  const shown = list.filter(m => !ql || m.name.toLowerCase().includes(ql)).sort((a, b) => a.inToday - b.inToday || a.name.localeCompare(b.name))
  const mark = m => apply(post('/api/gym/visit', { id: m.id, present: !m.inToday, d: todayISO() }), null, v => v && setList(v.members))
  const present = list.filter(m => m.inToday).length
  return <>
    <h3>{t('Who came in today')}</h3>
    <div className="muted small" style={{ marginBottom: 10 }}>{present === 1 ? t('1 member checked in today') : t('{0} members checked in today', present)}. {t('Members can also check in from their phone.')}</div>
    <SearchField value={q} onChange={e => setQ(e.target.value)} onClear={() => setQ('')} placeholder={t('Search members')} aria-label={t('Search members')} />
    <div className="card" style={{ padding: '4px 14px', marginTop: 10 }}>
      {shown.map((m, n) => <button key={m.id} className="row between" onClick={() => mark(m)} aria-pressed={!!m.inToday}
        style={{ width: '100%', padding: '11px 0', borderTop: n ? '1px solid var(--sep)' : 'none', background: 'none', color: 'inherit', textAlign: 'left', gap: 10 }}>
        <div style={{ minWidth: 0 }}><div className="pname capitalize" dir="auto">{m.name}</div>
          <div className="dim" style={{ fontSize: '.75rem' }}>{m.visits30 === 1 ? t('1 visit in the last 30 days') : t('{0} visits in the last 30 days', m.visits30 || 0)}</div></div>
        {m.inToday ? <span className="tag ok nocap"><Icon name="checkCircle" /> {t('Here today')}</span> : <span className="tag nocap">{t('Mark as here')}</span>}
      </button>)}
    </div>
  </>
}

// The month in retention: who started slipping away, who came back (and with which trainer),
// who was lost. A member is recovered when they show activity again within 30 days.
function RetentionSheet({ d, toast }) {
  const r = d.retention
  const monthName = new Date(r.month + '-15').toLocaleDateString(dateLocale(), { month: 'long', year: 'numeric' })
  const sendNow = () => post('/api/gym/digest/test').then(() => toast(t('Summary sent to your devices with notifications on'))).catch(e => toast(e.message))
  return <>
    <h3 className="capitalize">{t('Retention · {0}', monthName)}</h3>
    <div className="tiles" style={{ margin: '8px 0 12px' }}>
      <div className="tile"><div className="l">{t('Started slipping away')}</div><div className="v">{r.flagged}</div></div>
      <div className="tile"><div className="l">{t('Recovered')}</div><div className="v" style={{ color: r.recovered.length ? 'var(--green-ink)' : undefined }}>{r.recovered.length}</div></div>
      <div className="tile"><div className="l">{t('Lost')}</div><div className="v">{r.lost}</div></div>
      <div className="tile"><div className="l">{t('Still slipping away')}</div><div className="v" style={{ color: r.open ? 'var(--orange-ink)' : undefined }}>{r.open}</div></div>
    </div>
    <div className="small muted" style={{ marginBottom: 8 }}>{t('A member slips away when they show no activity (workouts, records or visits) for longer than their usual rhythm. They count as recovered if they come back within 30 days.')}</div>
    <h4 className="sec">{t('Recovered this month')}</h4>
    {!r.recovered.length ? <div className="empty small">{t('Nobody yet this month.')}</div>
      : <div className="card" style={{ padding: '4px 14px' }}>{r.recovered.map((x, n) => <div key={x.userId + x.end} className="row between" style={{ padding: '10px 0', borderTop: n ? '1px solid var(--sep)' : 'none', gap: 10 }}>
        <div style={{ minWidth: 0 }}><div className="pname capitalize" dir="auto">{x.name || t('Former member')}</div>
          <div className="dim" style={{ fontSize: '.75rem' }}>{x.trainerName ? t('Trainer: {0}', x.trainerName) : t('No trainer')} · {t('back after {0} days', x.days)}</div></div>
        <span className="tag ok nocap">{t('Came back')}</span>
      </div>)}</div>}
    <h4 className="sec">{t('Weekly summary')}</h4>
    <div className="small muted" style={{ marginBottom: 10 }}>{t('Every Monday morning you get a notification with the members who need a look, and each trainer gets their own list. It reaches the devices where notifications are on (Settings).')}</div>
    <Button icon="bell" onClick={sendNow}>{t('Send me this week’s summary now')}</Button>
  </>
}

// Who should train this member: every trainer with their load, the suggested one first.
function AssignSheet({ m, d, close, apply, navTo }) {
  const [shift, setShift] = useState(m.shift || '')
  const [perms, setPerms] = useState(m.perms || [])
  const canAssign = d.me?.owner || (d.me?.perms || []).includes('assign')
  const open = d.trainers.filter(x => !x.disabled && x.clients < x.limit)
  const inShift = m.shift ? open.filter(x => !x.shift || x.shift === m.shift) : open
  const pool = (inShift.length ? inShift : open).slice()
    .sort((a, b) => a.clients / a.limit - b.clients / b.limit || a.clients - b.clients || a.name.localeCompare(b.name))
  const best = pool[0]?.id
  const rows = [...d.trainers].sort((a, b) => (b.id === best) - (a.id === best) || a.name.localeCompare(b.name))
  return <>
    <h3 className="capitalize" dir="auto">{m.name}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>
      {t('Trains: {0}', shiftLabel(shift))}{m.trainerName ? ' · ' + t('Trainer: {0}', m.trainerName) : ''}
      {' · '}{m.planned ? t('Has workouts from their trainer') : t('No workouts assigned')}
      {' · '}{m.visits30 === 1 ? t('1 visit in the last 30 days') : t('{0} visits in the last 30 days', m.visits30 || 0)}
    </div>
    {progressTags(m.status?.progress, true).length > 0 && <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
      {progressTags(m.status?.progress, true).map(([cls, label]) => <span key={label} className={'tag nocap ' + cls}>{t(label)}</span>)}
    </div>}
    {d.me?.owner && <Button icon="chat" style={{ marginBottom: 12 }} onClick={() => { close(); navTo('/gym/chat/' + m.id) }}>{m.unread ? (m.unread === 1 ? t('1 new message') : t('{0} new messages', m.unread)) : t('Send a message')}</Button>}
    {d.me?.owner && <>
      <h4 className="sec" style={{ marginTop: 0 }}>{t('Permissions')}</h4>
      <PermList kind="member" perms={perms} onChange={p => { setPerms(p); apply(post('/api/gym/perms', { kind: 'member', id: m.id, perms: p })) }} />
    </>}
    {!canAssign ? null : <>
    <div className="small muted" style={{ margin: '12px 0 6px' }}>{t('Shift')}</div>
    <Segmented options={SHIFTS.map(([value, label]) => ({ value, label: t(label) }))} value={shift}
      onChange={v => { setShift(v); apply(post('/api/gym/shift', { kind: 'member', id: m.id, shift: v }), null) }} />
    <h4 className="sec">{t('Assign a trainer')}</h4>
    {m.outside && <div className="card small warn" style={{ marginBottom: 10 }}>{t('This member has a personal trainer from outside the gym. The gym can’t change that.')}</div>}
    {!d.trainers.length ? <div className="empty small">{t('Invite your first trainer to start assigning members.')}</div>
      : <div className="card" style={{ padding: '4px 14px' }}>
        {rows.map((x, n) => {
          const full = x.clients >= x.limit
          const cur = x.id === m.trainerId
          return <button key={x.id} disabled={full && !cur || m.outside} onClick={() => cur ? close() : apply(post('/api/gym/assign', { member: m.id, trainer: x.id }), t('{0} now trains {1}', x.name, m.name), close)}
            style={{ width: '100%', padding: '11px 0', borderTop: n ? '1px solid var(--sep)' : 'none', background: 'none', textAlign: 'left', color: 'inherit', opacity: full && !cur ? .5 : 1 }}>
            <div className="row between" style={{ gap: 8 }}>
              <div className="pname capitalize" dir="auto">{x.name}</div>
              <div className="row" style={{ gap: 6 }}>
                {x.id === best && !cur && <span className="tag acc nocap">{t('Suggested')}</span>}
                {cur && <span className="tag ok nocap">{t('Current')}</span>}
                <span className="dim small">{shiftLabel(x.shift)}</span>
              </div>
            </div>
            <div className="dim" style={{ fontSize: '.75rem', marginTop: 2 }}>{full ? t('Full · {0} of {1} clients', x.clients, x.limit) : t('{0} of {1} clients', x.clients, x.limit)}</div>
            <LoadBar n={x.clients} of={x.limit} />
          </button>
        })}
      </div>}
    {m.trainerId && <Button variant="ghost" className="dim" style={{ marginTop: 12 }}
      onClick={() => apply(post('/api/gym/unassign', { member: m.id }), t('{0} has no trainer now', m.name), close)}>{t('Remove trainer')}</Button>}
    </>}
  </>
}

export default function Gym() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  const toast = useUI(s => s.toast)
  const [d, setD] = useState(null)
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')
  const g = user?.gym
  const allowed = g?.role === 'owner' || (g?.role === 'trainer' && (g.perms || []).includes('members'))

  const load = () => api('/api/gym?d=' + todayISO()).then(setD).catch(e => toast(e.message))
  useEffect(() => { if (allowed) load() }, [allowed])
  if (!allowed) return null

  // Every change answers with the fresh overview, so the screen never shows a stale load.
  const apply = (p, msg, after) => p.then(v => { if (v?.members) setD(v); else load(); if (msg) toast(msg); after?.(v) }).catch(e => toast(e.message))
  const openMember = m => useUI.getState().openSheet(close => <AssignSheet m={m} d={d} close={close} apply={apply} navTo={nav} />)
  const create = (opts, close) => post('/api/gym/invite', opts)
    .then(async ({ invite }) => { close(); load(); const msg = await shareGymLink(invite.token, invite.kind, d.gym.name); if (msg) toast(msg) })
    .catch(e => toast(e.message))
  const invite = kind => useUI.getState().openSheet(close => <InviteSheet kind={kind} d={d} close={close} onCreate={create} />)
  const openTrainer = x => useUI.getState().openSheet(close => <TrainerSheet x={x} d={{ ...d, me: { ...d.me, ownerId: user.id } }} close={close} apply={apply} onRemove={removeTrainer} navTo={nav} />)
  const reshare = i => shareGymLink(i.token, i.kind, d.gym.name).then(msg => msg && toast(msg))
  const revoke = i => confirmSheet({
    title: i.kind === 'member' ? t('Cancel the member code?') : t('Cancel this invite?'),
    message: t('The link stops working at once. Anyone you already sent it to will need a new one.'),
    confirmText: t('Cancel invite'), danger: true,
    onConfirm: () => apply(post('/api/gym/invite/revoke', { token: i.token }), t('Invite cancelled'))
  })
  const removeTrainer = x => confirmSheet({
    title: t('Remove {0} from the gym?', x.name),
    message: t('Their gym members go back to the list without a trainer, so you can reassign them. Clients they brought themselves stay with them.'),
    confirmText: t('Remove'), danger: true,
    onConfirm: () => apply(post('/api/gym/staff/remove', { id: x.id }), t('{0} no longer works at the gym', x.name))
  })
  const autoAssign = () => post('/api/gym/auto-assign').then(v => {
    setD(v)
    if (filter === 'unassigned') setFilter('all')   // the list it showed has just emptied
    const { assigned, left } = v.result
    toast(left ? t('{0} assigned · {1} without room', assigned, left) : assigned === 1 ? t('1 member assigned') : t('{0} members assigned', assigned))
  }).catch(e => toast(e.message))

  if (!d) return <div><div className="hdr"><GymLogo id={user.gym.id} v={user.gym.logo} size={34} /><div style={{ flex: 1, marginLeft: 10 }}><h1 style={{ margin: 0 }}>{user.gym.name}</h1><div className="sub">{t('Loading…')}</div></div></div></div>

  const unassigned = d.members.filter(m => !m.trainerId && !m.outside)
  const attention = d.members.filter(needsLook)
  const ql = q.trim().toLowerCase()
  const shown = d.members
    .filter(m => filter === 'all' || (filter === 'unassigned' ? !m.trainerId && !m.outside : needsLook(m)))
    .filter(m => !ql || m.name.toLowerCase().includes(ql) || (m.trainerName || '').toLowerCase().includes(ql))
    // members nobody trains first, then those who need a look, then by name
    .sort((a, b) => (!b.trainerId && !b.outside) - (!a.trainerId && !a.outside) || needsLook(b) - needsLook(a) || a.name.localeCompare(b.name))
  const isOwner = !!d.me?.owner
  const canAssign = isOwner || (d.me?.perms || []).includes('assign')
  const canPublish = isOwner || (d.me?.perms || []).includes('content')
  const staffInvites = d.invites.filter(i => i.kind === 'trainer')
  const openReception = () => useUI.getState().openSheet(close => <ReceptionSheet d={d} apply={apply} close={close} />)
  const openRetention = () => useUI.getState().openSheet(close => <RetentionSheet d={d} toast={toast} close={close} />)
  // The member list as a spreadsheet (Excel opens it). The BOM keeps accents right in Excel.
  const exportCsv = async () => {
    try {
      const r = await fetch('/api/gym/export.csv')
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status)
      const name = (r.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'socios.csv'
      const blob = await r.blob()
      if (MOBILE) { await shareExport('\ufeff' + (await blob.text()).replace(/^\ufeff/, ''), name); return }
      const url = URL.createObjectURL(blob), a = document.createElement('a')
      a.href = url; a.download = name; document.body.append(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      toast(t('Member list downloaded'))
    } catch (e) { toast(e.message) }
  }
  const trainerName = id => d.trainers.find(x => x.id === id)?.name
  const showList = f => { setFilter(f); requestAnimationFrame(() => document.getElementById('gym-members')?.scrollIntoView({ behavior: 'smooth', block: 'start' })) }

  return <div>
    <div className="hdr">
      <GymLogo id={d.gym.id} v={d.gym.logo} size={34} />
      <div style={{ flex: 1, marginLeft: 10, minWidth: 0 }}><h1 style={{ margin: 0 }} className="capitalize">{d.gym.name}</h1>
        <div className="sub">{t('{0} plan · {1} members · {2} trainers', t(GYM_PLAN[d.gym.plan] || d.gym.plan), d.members.length, d.trainers.length)}</div></div>
    </div>

    {/* three numbers, the way a summary reads at a glance; the rest is one level deeper */}
    <div className="card sumrow">
      <div><div className="v">{d.members.length}</div><div className="l">{t('Members')}</div></div>
      <button onClick={openReception}><div className="v">{d.today?.present || 0}</div><div className="l">{t('At the gym today')}</div></button>
      <button onClick={openRetention}><div className="v" style={{ color: d.retention?.recovered.length ? 'var(--green-ink)' : undefined }}>{d.retention?.recovered.length || 0}</div><div className="l">{t('Recovered this month')}</div></button>
    </div>

    {(unassigned.length > 0 || attention.length > 0) && <div className="sect">
      <span className="sect-t">{t('Needs attention')}</span>
      <div className="sect-b">
        {unassigned.length > 0 && <div className="lrow tap" role="button" tabIndex={0} onClick={() => showList('unassigned')}>
          <span className="lrow-i" style={{ '--tint': 'var(--orange)' }}><Icon name="person" /></span>
          <div className="lrow-m"><span className="lrow-t">{t('No trainer')}</span></div>
          <span className="lrow-v">{unassigned.length}</span>
          {canAssign && d.trainers.length > 0 && <button className="pill" onClick={e => { e.stopPropagation(); autoAssign() }}>{t('Assign')}</button>}
        </div>}
        {attention.length > 0 && <button className="lrow tap" onClick={() => showList('attention')}>
          <span className="lrow-i" style={{ '--tint': 'var(--red)' }}><Icon name="flag" /></span>
          <div className="lrow-m"><span className="lrow-t">{t('Need a look')}</span></div>
          <span className="lrow-v">{attention.length}</span>
          <Icon name="chevronRight" className="lrow-c" />
        </button>}
      </div>
    </div>}

    <div className="cols">
      <div>
        <h4 className="sec" id="gym-members" style={{ marginTop: 0 }}>{t('Members')}</h4>
        <SearchField value={q} onChange={e => setQ(e.target.value)} onClear={() => setQ('')} placeholder={t('Search members or trainers')} aria-label={t('Search members or trainers')} />
        <div className="chips" style={{ margin: '10px 0' }}>
          {FILTERS.map(([v, label]) => <button key={v} className={'chip nocap' + (filter === v ? ' on' : '')} aria-pressed={filter === v} onClick={() => setFilter(v)}>{t(label)}</button>)}
        </div>
        {!d.members.length ? <div className="empty small">{t('No members yet. Invite them with a member link, or your trainers invite their clients for the gym.')}</div>
          : !shown.length ? <div className="empty small">{t('Nobody here.')}</div>
          : <div className="card" style={{ padding: '4px 14px' }}>
            {shown.map((m, n) => {
              const issue = issueOf(m)
              return <button key={m.id} className="row between" onClick={() => openMember(m)}
                style={{ width: '100%', padding: '11px 0', borderTop: n ? '1px solid var(--sep)' : 'none', background: 'none', textAlign: 'left', color: 'inherit', gap: 10 }}>
                <Avatar id={m.id} v={m.avatar} name={m.name} size={40} />
                <div style={{ minWidth: 0, flex: '1 1 40%' }}><div className="pname capitalize" dir="auto">{m.name}</div>
                  <div className="dim" style={{ fontSize: '.75rem' }}>
                    {m.trainerName ? t('Trainer: {0}', m.trainerName) : m.outside ? t('Outside trainer') : <span style={{ color: 'var(--orange-ink)' }}>{t('No trainer')}</span>}
                    {' · ' + shiftLabel(m.shift)}
                  </div></div>
                <div className="row" style={{ gap: 6, flex: '0 1 auto', flexWrap: 'wrap', justifyContent: 'flex-end', minWidth: 0 }}>
                  {m.unread > 0 && <span className="tag unread nocap" aria-label={t('{0} unread messages', m.unread)}><Icon name="chat" /> {m.unread}</span>}
                  {issue && <span className={'tag nocap ' + issue[0]}>{issue[1]}</span>}
                </div>
                <Icon name="chevronRight" className="dim" style={{ flexShrink: 0 }} />
              </button>
            })}
          </div>}
      </div>

      <div>
        <h4 className="sec" style={{ marginTop: 0 }}>{t('Trainers')}</h4>
        <div className="card" style={{ padding: d.trainers.length ? '4px 14px' : undefined }}>
          {!d.trainers.length && <div className="dim small">{t('No trainers yet. Invite them with a link: each one signs in with their own profile.')}</div>}
          {d.trainers.map((x, n) => <button key={x.id} disabled={!isOwner} onClick={() => openTrainer(x)}
            style={{ display: 'block', width: '100%', padding: '11px 0', borderTop: n ? '1px solid var(--sep)' : 'none', background: 'none', textAlign: 'left', color: 'inherit' }}>
            <div className="row between" style={{ gap: 8 }}>
              <Avatar id={x.id} v={x.avatar} name={x.name} size={40} />
              <div style={{ minWidth: 0, flex: 1 }}><div className="pname capitalize" dir="auto">{x.name}</div>
                <div className="dim" style={{ fontSize: '.75rem' }}>{t('{0} of {1} gym members', x.clients, x.limit)} · {shiftLabel(x.shift)}</div>
                <div className="dim" style={{ fontSize: '.75rem' }}>{x.id === user.id && isOwner ? t('Owner') : permText('trainer', x.perms || [])}</div></div>
              {isOwner && <Icon name="chevronRight" className="dim" />}
            </div>
            <LoadBar n={x.clients} of={x.limit} />
          </button>)}
        </div>

        {isOwner && <div className="sect" style={{ marginTop: 22 }}>
          <span className="sect-t">{t('Invite')}</span>
          <div className="sect-b">
            <button className="lrow tap" onClick={() => invite('trainer')} disabled={d.trainers.length + staffInvites.length >= d.gym.limits.trainers}>
              <span className="lrow-i" style={{ '--tint': 'var(--blue)' }}><Icon name="link" /></span>
              <div className="lrow-m"><span className="lrow-t">{t('Invite a trainer')}</span></div>
              <Icon name="chevronRight" className="lrow-c" />
            </button>
            <button className="lrow tap" onClick={() => invite('member')}>
              <span className="lrow-i" style={{ '--tint': 'var(--green)' }}><Icon name="person" /></span>
              <div className="lrow-m"><span className="lrow-t">{t('Invite members')}</span></div>
              <Icon name="chevronRight" className="lrow-c" />
            </button>
            {d.invites.map(i => <div key={i.token} className="lrow">
              <div className="lrow-m"><span className="lrow-t">{i.kind === 'trainer' ? t('Trainer invite waiting') : t('Member link')}</span>
                <span className="lrow-s">{permText(i.kind, i.perms || [])}{i.trainerId && trainerName(i.trainerId) ? ' · ' + t('Goes to {0}', trainerName(i.trainerId)) : ''} · {t('Valid until {0}', fmtDate(i.expires.slice(0, 10)))}</span></div>
              <button className="iconbtn" style={{ width: 44, height: 44 }} onClick={() => reshare(i)} aria-label={t('Share again')}><Icon name="link" /></button>
              <button className="iconbtn" style={{ width: 44, height: 44, color: 'var(--red-ink)' }} onClick={() => revoke(i)} aria-label={t('Cancel invite')}><Icon name="trash" /></button>
            </div>)}
          </div>
          <span className="sect-f">{t('Choose what they may do before you send the link.')}</span>
        </div>}

        {isOwner && <div className="sect">
          <div className="sect-b">
            {!d.trainers.some(x => x.id === user.id) && <button className="lrow tap" disabled={d.trainers.length >= d.gym.limits.trainers}
              onClick={() => apply(post('/api/gym/staff/self'), t('You now train at {0}', d.gym.name))}>
              <span className="lrow-i" style={{ '--tint': 'var(--indigo)' }}><Icon name="dumbbell" /></span>
              <div className="lrow-m"><span className="lrow-t">{t('Train here too')}</span></div>
            </button>}
            <button className="lrow tap" onClick={exportCsv}>
              <span className="lrow-i" style={{ '--tint': 'var(--grey)' }}><Icon name="download" /></span>
              <div className="lrow-m"><span className="lrow-t">{t('Download the member list (Excel)')}</span></div>
            </button>
          </div>
        </div>}
      </div>
    </div>
  </div>
}
