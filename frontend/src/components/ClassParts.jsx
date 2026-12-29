import { useEffect, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { post, seatsText, isFull, dayLong, weekdayName, creditsText, bookedText, packText, balanceText } from '../lib/classes.js'
import { confirmSheet } from '../sheets.jsx'
import Avatar from './Avatar.jsx'
import Icon from './Icon.jsx'
import TrainerProfileView, { profileIsEmpty } from './TrainerProfileView.jsx'
import { Button, SearchField, Switch, TextField } from './ui.jsx'

const toast = m => useUI.getState().toast(m)
const openSheet = r => useUI.getState().openSheet(r)

/* ---------------- the teacher ---------------- */

function InstructorSheet({ id }) {
  const [p, setP] = useState(undefined)
  useEffect(() => { api('/api/gym/instructor?id=' + encodeURIComponent(id)).then(setP).catch(e => { toast(e.message); setP(null) }) }, [id])
  if (p === undefined) return <div className="muted small">{t('Loading…')}</div>
  if (!p) return null
  return <>
    <TrainerProfileView photo={{ id: p.id, v: p.avatar }} profile={p.profile} />
    {profileIsEmpty(p.profile) && <div className="dim small" style={{ margin: '4px 2px 12px' }}>{t('{0} has not written a profile yet.', p.name)}</div>}
    {p.teaches.length > 0 && <div className="card">
      <h2 style={{ margin: '0 0 8px', fontSize: 17 }}>{t('Teaches')}</h2>
      {p.teaches.map((x, i) => <div key={i} className="row between small" style={{ padding: '6px 0', borderTop: i ? '1px solid var(--sep)' : 'none' }}>
        <span style={{ fontWeight: 500 }}>{x.name}</span><span className="muted">{weekdayName(x.weekday)} · {x.time}</span></div>)}
    </div>}
  </>
}
export const instructorSheet = id => openSheet(() => <InstructorSheet id={id} />)

/* ---------------- one session, as a card ---------------- */

/** A session in a list. `onAct` books or cancels (members); `onOpen` opens the list (the gym). */
export function SessionCard({ s, onAct, onOpen, busy }) {
  const free = Math.max(0, s.cap - s.taken)
  const closed = s.cancelled || s.started
  const notYet = !closed && s.opens > Date.now()
  const tone = s.cancelled ? 'bad' : s.mine === 'booked' ? 'ok' : s.mine === 'waiting' ? 'warn' : isFull(s) || free === 1 || free / s.cap <= 0.2 ? 'warn' : ''
  const action = !onAct || s.started || s.cancelled ? null
    : s.mine === 'booked' ? { label: t('Cancel'), kind: 'tinted', icon: 'xmark' }
    : s.mine === 'waiting' ? { label: t('Leave the list'), kind: 'tinted', icon: 'xmark' }
    : s.cancelled ? null
    : notYet ? { label: t('Opens {0}', new Date(s.opens).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })), kind: 'tinted', disabled: true }
    : isFull(s) ? { label: t('Join the waiting list'), kind: 'tinted', icon: 'clock' }
    : { label: t('Book'), kind: 'primary', icon: 'check' }
  return <div className={'card' + (onOpen ? ' tappable' : '')} style={{ opacity: closed && !s.mine ? 0.6 : 1, cursor: onOpen ? 'pointer' : undefined, ...(s.mine === 'booked' ? { borderColor: 'var(--acc)' } : null) }}
    onClick={onOpen ? () => onOpen(s) : undefined}>
    <div className="row" style={{ gap: 12, alignItems: 'flex-start' }}>
      <div style={{ width: 52, flex: 'none' }}>
        <div style={{ fontWeight: 700, fontSize: 17, fontVariantNumeric: 'tabular-nums' }}>{s.time}</div>
        <div className="dim" style={{ fontSize: '.75rem' }}>{t('{0} min', s.minutes)}</div>
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, overflowWrap: 'anywhere', textDecoration: s.cancelled ? 'line-through' : undefined }}>{s.name}</div>
        <div className="muted small row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
          {s.instructor
            ? <button style={{ display: 'inline-flex', alignItems: 'center', gap: 6, width: 'auto', background: 'none', border: 0, padding: 0, margin: 0, color: 'inherit', font: 'inherit', minHeight: 28 }}
                onClick={e => { e.stopPropagation(); instructorSheet(s.instructor.id) }} aria-label={t('See {0}’s profile', s.instructor.name)}>
                <Avatar id={s.instructor.id} v={s.instructor.avatar} name={s.instructor.name} size={22} />
                <span style={{ textDecoration: 'underline', textDecorationColor: 'var(--sep)', textUnderlineOffset: 3 }}>{s.instructor.name}</span></button>
            : <span>{t('Instructor to be confirmed')}</span>}
          {s.room && <span>· {s.room}</span>}
          {s.cost > 0 && <span>· {creditsText(s.cost)}</span>}
        </div>
        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          <span className={'tag nocap' + (tone ? ' ' + tone : '')}>
            {s.cancelled ? t('Cancelled')
              : s.mine === 'booked' ? <><Icon name="checkCircle" /> {s.mySpot ? t('Your spot: {0}', s.mySpot) : t('You have a seat')}</>
              : s.mine === 'waiting' ? <><Icon name="clock" /> {t('Waiting list: number {0}', s.position)}</>
              : seatsText(s)}</span>
          {s.mine && !s.cancelled && <span className="dim" style={{ fontSize: '.75rem', alignSelf: 'center' }}>{seatsText(s)}</span>}
          {s.cancelled && s.reason && <span className="dim small">{s.reason}</span>}
          {s.standing && <span className="dim" style={{ fontSize: '.75rem', alignSelf: 'center', display: 'inline-flex', gap: 4, alignItems: 'center' }}><Icon name="history" /> {t('Every week')}</span>}
        </div>
      </div>
      {action && <button className={'btn sm ' + action.kind} style={{ margin: 0, flex: 'none', minHeight: 44 }} disabled={busy || action.disabled}
        onClick={e => { e.stopPropagation(); onAct(s) }}>{action.icon && <Icon name={action.icon} />}{action.label}</button>}
      {onOpen && !action && <Icon name="chevronRight" className="dim" style={{ alignSelf: 'center' }} />}
    </div>
  </div>
}

/* ---------------- the list of one session, for the gym and the teacher ---------------- */

const STATE = { booked: ['', 'Booked'], attended: ['ok', 'Came'], noshow: ['bad', 'Did not come'], late: ['warn', 'Late cancel'] }
const missText = m => [m.late ? (m.late === 1 ? t('1 late cancel') : t('{0} late cancels', m.late)) : null, m.noshow ? (m.noshow === 1 ? t('1 no-show') : t('{0} no-shows', m.noshow)) : null].filter(Boolean).join(' · ')

function RosterSheet({ sessionKey, close, staff, onChange }) {
  const [d, setD] = useState(null)
  const [adding, setAdding] = useState(false)
  const [q, setQ] = useState('')
  const load = () => api('/api/gym/classes/roster?key=' + encodeURIComponent(sessionKey)).then(setD).catch(e => { toast(e.message); close() })
  useEffect(() => { load() }, [sessionKey])
  if (!d) return <div className="muted small">{t('Loading…')}</div>
  const s = d.session
  const act = (p, msg) => p.then(() => { load(); onChange?.(); if (msg) toast(msg) }).catch(e => toast(e.message))
  const mark = (p, state) => act(post('/api/gym/classes/attend', { key: s.key, id: p.id, state }))
  const remove = p => confirmSheet({ title: t('Take {0} off this class?', p.name), message: t('Their seat goes to the first person waiting. It does not count as a late cancel.'),
    confirmText: t('Take off'), danger: true, onConfirm: () => act(post('/api/gym/classes/remove', { key: s.key, id: p.id }), t('Done')) })
  const add = m => act(post('/api/gym/classes/add', { key: s.key, id: m.id }).then(r => { setAdding(false); setQ(''); toast(r.state === 'booked' ? t('{0} has a seat', m.name) : t('{0} is on the waiting list', m.name)) }))
  const cancelIt = () => useUI.getState().openSheet(c => <CancelSession s={s} close={c} onDone={() => { load(); onChange?.() }} />)
  const restore = () => act(post('/api/gym/classes/session/cancel', { key: s.key, restore: true }), t('The class is back on'))
  const setTeacher = id => act(post('/api/gym/classes/session/instructor', { key: s.key, id }), t('Instructor changed for this class'))
  const inClass = new Set([...d.booked.filter(b => b.state !== 'late').map(b => b.id), ...d.waiting.map(w => w.id)])
  const ql = q.trim().toLowerCase()
  const candidates = d.members.filter(m => !inClass.has(m.id) && (!ql || m.name.toLowerCase().includes(ql))).slice(0, 30)
  // attendance is marked from a little before the class starts
  const canMark = s.started || s.start - Date.now() < 3 * 3600000
  const seats = d.booked.filter(b => b.state !== 'late')
  const lates = d.booked.filter(b => b.state === 'late')

  const Person = ({ p, children, sub }) => <div className="row between" style={{ gap: 10, padding: '10px 0', borderTop: '1px solid var(--sep)' }}>
    <div className="row" style={{ gap: 10, minWidth: 0 }}><Avatar id={p.id} v={p.avatar} name={p.name} size={34} />
      <div style={{ minWidth: 0 }}><div className="capitalize" style={{ overflowWrap: 'anywhere' }} dir="auto">{p.name}</div>
        {(sub || missText(p.misses)) && <div className="dim" style={{ fontSize: '.75rem' }}>{[sub, missText(p.misses)].filter(Boolean).join(' · ')}</div>}</div></div>
    <div className="row" style={{ gap: 6, flex: 'none' }}>{children}</div>
  </div>

  return <>
    <h3 style={{ marginBottom: 2 }}>{s.name}</h3>
    <div className="muted small">{dayLong(s.date)} · {s.time} · {t('{0} min', s.minutes)}{s.room ? ' · ' + s.room : ''}</div>
    <div className="small" style={{ margin: '6px 0 12px' }}>{s.instructor ? t('With {0}', s.instructor.name) : t('Instructor to be confirmed')} · <b>{t('{0} of {1} seats taken', s.taken, s.cap)}</b>{s.waiting ? ' · ' + t('{0} waiting', s.waiting) : ''}</div>
    {s.cancelled && <div className="card small" style={{ borderColor: 'var(--red)' }}><b>{t('Cancelled')}</b>{s.reason ? ' · ' + s.reason : ''}</div>}

    <h4 className="sec" style={{ marginTop: 4 }}>{t('Seats')}</h4>
    {seats.length === 0 && <div className="dim small">{t('Nobody has booked yet.')}</div>}
    {seats.map(p => <Person key={p.id} p={p} sub={[p.spot ? t('Spot {0}', p.spot) : null, p.from === 'waiting' ? t('From the waiting list') : p.from === 'standing' ? t('Every week') : null,
      p.unpaid ? t('No credit used') : null, p.unlimited ? t('Unlimited') : p.credits != null ? t('{0} left', p.credits) : null].filter(Boolean).join(' · ') || null}>
      {canMark && !s.cancelled ? <>
        <button className={'btn xs ' + (p.state === 'attended' ? 'primary' : 'tinted')} style={{ margin: 0, minHeight: 36 }} aria-pressed={p.state === 'attended'} onClick={() => mark(p, p.state === 'attended' ? 'booked' : 'attended')}><Icon name="check" />{t('Came')}</button>
        <button className={'btn xs ' + (p.state === 'noshow' ? 'danger' : 'tinted')} style={{ margin: 0, minHeight: 36 }} aria-pressed={p.state === 'noshow'} onClick={() => mark(p, p.state === 'noshow' ? 'booked' : 'noshow')}>{t('Did not come')}</button>
      </> : <span className={'tag nocap ' + STATE[p.state][0]}>{t(STATE[p.state][1])}</span>}
      {d.manage && !s.started && <button className="iconbtn" onClick={() => remove(p)} aria-label={t('Take {0} off this class', p.name)}><Icon name="xmark" /></button>}
    </Person>)}

    {d.waiting.length > 0 && <>
      <h4 className="sec">{t('Waiting list')}</h4>
      {d.waiting.map((p, i) => <Person key={p.id} p={p} sub={t('Number {0}', i + 1)}>
        {d.manage && !s.started && <button className="iconbtn" onClick={() => remove(p)} aria-label={t('Take {0} off this class', p.name)}><Icon name="xmark" /></button>}
      </Person>)}
    </>}
    {lates.length > 0 && <>
      <h4 className="sec">{t('Cancelled late')}</h4>
      {lates.map(p => <Person key={p.id} p={p}><span className="tag nocap warn">{t('Late cancel')}</span></Person>)}
    </>}

    {d.manage && !s.started && !s.cancelled && <>
      {adding ? <div style={{ marginTop: 12 }}>
        <SearchField value={q} onChange={e => setQ(e.target.value)} onClear={() => setQ('')} placeholder={t('Search members')} aria-label={t('Search members')} autoFocus />
        <div className="chips" style={{ flexWrap: 'wrap', marginTop: 8 }}>
          {candidates.map(m => <button key={m.id} className="chip nocap" onClick={() => add(m)}>{m.name}</button>)}
          {!candidates.length && <span className="dim small">{t('No members to add')}</span>}
        </div>
      </div> : <Button icon="plus" style={{ marginTop: 12 }} onClick={() => setAdding(true)}>{t('Book a member in')}</Button>}
      {staff?.length > 0 && <>
        <h4 className="sec">{t('Who teaches this one')}</h4>
        <div className="chips" style={{ flexWrap: 'wrap' }}>
          {staff.map(x => <button key={x.id} className={'chip nocap' + (s.instructor?.id === x.id ? ' on' : '')} aria-pressed={s.instructor?.id === x.id} onClick={() => setTeacher(x.id)}>{x.name}</button>)}
        </div>
      </>}
      <Button variant="ghost" style={{ marginTop: 14, color: 'var(--red-ink)' }} onClick={cancelIt}>{t('Cancel this class')}</Button>
    </>}
    {d.manage && !s.started && s.cancelled && <Button style={{ marginTop: 14 }} onClick={restore}>{t('Put the class back on')}</Button>}
  </>
}
export const rosterSheet = (key, opts = {}) => openSheet(close => <RosterSheet sessionKey={key} close={close} {...opts} />)

function CancelSession({ s, close, onDone }) {
  const [reason, setReason] = useState('')
  const n = s.taken + s.waiting
  return <>
    <h3>{t('Cancel {0}?', s.name)}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{dayLong(s.date)} · {s.time}. {n ? (n === 1 ? t('The 1 person booked or waiting gets a notification.') : t('The {0} people booked or waiting get a notification.', n)) : t('Nobody has booked yet.')}</div>
    <TextField value={reason} onChange={e => setReason(e.target.value)} placeholder={t('Reason (optional)')} maxLength={140} aria-label={t('Reason (optional)')} />
    <button className="btn danger" style={{ marginTop: 14 }} onClick={() => post('/api/gym/classes/session/cancel', { key: s.key, reason }).then(() => { close(); onDone(); toast(t('Class cancelled')) }).catch(e => toast(e.message))}>{t('Cancel the class')}</button>
    <Button variant="ghost" className="dim" onClick={close}>{t('Keep it')}</Button>
  </>
}

/* ---------------- spots ---------------- */

/** The room's numbered spots (bikes, mats): taken ones greyed out, the member's own marked. */
function SpotSheet({ s, close, onPick }) {
  const taken = new Set((s.spotsTaken || []).filter(n => n !== s.mySpot))
  const cols = s.cap <= 12 ? 4 : s.cap <= 30 ? 5 : 6
  return <>
    <h3 style={{ marginBottom: 2 }}>{s.mySpot ? t('Change your spot') : t('Pick your spot')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{s.name} · {dayLong(s.date)} · {s.time}</div>
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: 8 }}>
      {Array.from({ length: s.cap }, (_, i) => i + 1).map(n => {
        const mine = n === s.mySpot, gone = taken.has(n)
        return <button key={n} className={'btn ' + (mine ? 'primary' : 'tinted')} disabled={gone}
          style={{ margin: 0, minHeight: 48, fontVariantNumeric: 'tabular-nums', fontWeight: 600, opacity: gone ? 0.35 : 1 }}
          aria-label={gone ? t('Spot {0}, taken', n) : mine ? t('Spot {0}, yours', n) : t('Spot {0}', n)} aria-pressed={mine}
          onClick={() => { close(); if (!mine) onPick(n) }}>{n}</button>
      })}
    </div>
    <div className="dim small" style={{ marginTop: 10 }}>{t('Greyed-out spots are taken.')}</div>
  </>
}
export const spotSheet = (s, onPick) => openSheet(close => <SpotSheet s={s} close={close} onPick={onPick} />)

/** Books `s`, asking for a spot first when the class has them and there is room. */
export function bookSession(s) {
  const go = spot => post('/api/classes/book', { key: s.key, ...(spot ? { spot } : {}) }).then(r => { toast(bookedText(r)); return r })
  if (s.spots && !isFull(s)) return new Promise((resolve, reject) => spotSheet(s, n => go(n).then(resolve, reject)))
  return go()
}

/* ---------------- one class, for a member ---------------- */

function ClassSheet({ s, close, onChange }) {
  const [standing, setStanding] = useState(!!s.standing)
  const toggle = on => {
    setStanding(on)
    post('/api/classes/standing', { slotId: s.slotId, on }).then(r => {
      const b = r.made.find(m => m.key === s.key) || r.made[0]
      toast(!on ? t('No longer booked every week') : b ? (b.state === 'booked' ? t('Booked every week. This one is booked too.') : t('Booked every week. This one is full: you are number {0} on the waiting list.', b.position)) : t('Booked every week, as soon as each class opens'))
      onChange?.()
    }).catch(e => { setStanding(!on); toast(e.message) })
  }
  const moveSpot = () => { close(); spotSheet(s, n => post('/api/classes/spot', { key: s.key, spot: n }).then(r => { toast(t('Your spot: {0}', r.spot)); onChange?.() }).catch(e => toast(e.message))) }
  return <>
    <h3 style={{ marginBottom: 2 }}>{s.name}</h3>
    <div className="muted small">{dayLong(s.date)} · {s.time} · {t('{0} min', s.minutes)}{s.room ? ' · ' + s.room : ''}</div>
    <div className="small" style={{ margin: '6px 0 12px' }}>{s.instructor
      ? <button className="link" style={{ background: 'none', border: 0, padding: 0, color: 'var(--acc-ink, var(--acc))', font: 'inherit', minHeight: 32 }} onClick={() => { close(); instructorSheet(s.instructor.id) }}>{t('With {0}', s.instructor.name)}</button>
      : t('Instructor to be confirmed')} · {seatsText(s)}{s.cost > 0 ? ' · ' + creditsText(s.cost) : ''}</div>
    {s.about && <p className="small" style={{ whiteSpace: 'pre-wrap', margin: '0 0 12px' }}>{s.about}</p>}
    {s.mine === 'booked' && s.spots && !s.started && <Button icon="pencil" onClick={moveSpot}>{s.mySpot ? t('Change spot (now {0})', s.mySpot) : t('Pick your spot')}</Button>}
    <div className="card row between" style={{ gap: 12, marginTop: 12 }}>
      <div style={{ minWidth: 0 }}><div style={{ fontWeight: 600 }}>{t('Every week')}</div>
        <div className="dim small">{t('Book me into {0} on {1} at {2} as soon as each class opens. Cancelling one date does not stop the rest.', s.name, weekdayName(new Date(s.date + 'T12:00:00Z').getUTCDay()).toLowerCase(), s.time)}</div></div>
      <Switch checked={standing} onChange={toggle} label={t('Every week')} />
    </div>
  </>
}
export const classSheet = (s, opts = {}) => openSheet(close => <ClassSheet s={s} close={close} {...opts} />)

/** A member's packs: what is left and what each one was. */
function PacksSheet({ credits }) {
  return <>
    <h3 style={{ marginBottom: 2 }}>{t('Your class credits')}</h3>
    <div style={{ fontSize: credits.unlimited ? 24 : 34, fontWeight: 700, margin: '4px 0 2px', fontVariantNumeric: 'tabular-nums' }}>{credits.unlimited ? balanceText(credits) : credits.left}</div>
    {credits.unlimited && credits.left > 0 && <div className="dim small">{t('Plus {0} in other packs, for when the plan ends.', credits.left)}</div>}
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Each booking uses the credits the class costs. Cancel in time and they come back; a late cancel or a no-show keeps them. Packs are bought at the gym.')}</div>
    {credits.packs.map((k, i) => <div key={k.id} className="row between small" style={{ padding: '8px 0', borderTop: i ? '1px solid var(--sep)' : 'none', opacity: k.expired || !k.left ? 0.6 : 1 }}>
      <span>{packText(k)}</span>{k.note && <span className="dim">{k.note}</span>}</div>)}
    {!credits.packs.length && <div className="dim small">{t('You have no packs yet. Ask at the desk.')}</div>}
  </>
}
export const packsSheet = credits => openSheet(() => <PacksSheet credits={credits} />)
