import { useEffect, useState } from 'react'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { post, seatsText, isFull, dayLong, weekdayName } from '../lib/classes.js'
import { confirmSheet } from '../sheets.jsx'
import Avatar from './Avatar.jsx'
import Icon from './Icon.jsx'
import TrainerProfileView, { profileIsEmpty } from './TrainerProfileView.jsx'
import { Button, SearchField, TextField } from './ui.jsx'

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
        </div>
        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
          <span className={'tag nocap' + (tone ? ' ' + tone : '')}>
            {s.cancelled ? t('Cancelled')
              : s.mine === 'booked' ? <><Icon name="checkCircle" /> {t('You have a seat')}</>
              : s.mine === 'waiting' ? <><Icon name="clock" /> {t('Waiting list: number {0}', s.position)}</>
              : seatsText(s)}</span>
          {s.mine && !s.cancelled && <span className="dim" style={{ fontSize: '.75rem', alignSelf: 'center' }}>{seatsText(s)}</span>}
          {s.cancelled && s.reason && <span className="dim small">{s.reason}</span>}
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
    {seats.map(p => <Person key={p.id} p={p} sub={p.from === 'waiting' ? t('From the waiting list') : null}>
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
