import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { post, WEEKDAYS, weekdayName, addDays, dayLabel, creditsText, packText, balanceText } from '../lib/classes.js'
import { confirmSheet } from '../sheets.jsx'
import { SessionCard, rosterSheet } from '../components/ClassParts.jsx'
import Icon from '../components/Icon.jsx'
import Avatar from '../components/Avatar.jsx'
import { Button, SearchField, Segmented, Stepper, Switch, TextArea, TextField } from '../components/ui.jsx'

// Running the gym's group classes (Trainnery): what the gym offers, the weekly timetable, the
// booking rules, and each day's classes with their lists. The owner, and staff the gym gave
// "Classes", see this screen; the rules are enforced by api/trainer/classes.js.

const toast = m => useUI.getState().toast(m)
const openSheet = r => useUI.getState().openSheet(r)

function TypeSheet({ type, rules, close, onSaved, onDelete }) {
  const [v, setV] = useState({ spots: false, cost: 1, ...(type || { name: '', about: '', minutes: 60, cap: 12, room: '' }) })
  const set = (k, x) => setV(o => ({ ...o, [k]: x }))
  const save = () => post('/api/gym/classes/type', v).then(r => { close(); onSaved(r); toast(type ? t('Class saved') : t('Class created')) }).catch(e => toast(e.message))
  return <>
    <h3>{type ? t('Edit class') : t('New class')}</h3>
    <label className="small muted" htmlFor="ct-name">{t('Name')}</label>
    <TextField id="ct-name" value={v.name} onChange={e => set('name', e.target.value)} placeholder={t('Spinning, Yoga, Functional…')} maxLength={60} />
    <label className="small muted" htmlFor="ct-about" style={{ display: 'block', marginTop: 10 }}>{t('Description (optional)')}</label>
    <TextArea id="ct-about" value={v.about} onChange={e => set('about', e.target.value)} rows={3} maxLength={600} placeholder={t('What it is and who it suits')} />
    <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
      <Stepper label={t('Duration')} unit="min" value={v.minutes} step={5} decimal={false} onChange={x => set('minutes', x)} />
      <Stepper label={t('Seats')} value={v.cap} step={1} decimal={false} onChange={x => set('cap', x)} />
    </div>
    <label className="small muted" htmlFor="ct-room" style={{ display: 'block', marginTop: 10 }}>{t('Room (optional)')}</label>
    <TextField id="ct-room" value={v.room} onChange={e => set('room', e.target.value)} placeholder={t('Room 1')} maxLength={40} />
    <div className="row between" style={{ gap: 12, marginTop: 14 }}>
      <div style={{ minWidth: 0 }}><div>{t('Members pick their spot')}</div><div className="dim small">{t('Numbered spots from 1 to the class size, like bikes or mats.')}</div></div>
      <Switch checked={v.spots} onChange={x => set('spots', x)} label={t('Members pick their spot')} />
    </div>
    {!!rules?.useCredits && <div style={{ marginTop: 12 }}><Stepper label={t('Credits per class')} unit={t('0 = free')} value={v.cost} step={1} decimal={false} onChange={x => set('cost', Math.min(10, x))} /></div>}
    <Button variant="primary" style={{ marginTop: 16 }} disabled={!v.name.trim()} onClick={save}>{t('Save')}</Button>
    {type && <Button variant="ghost" style={{ marginTop: 6, color: 'var(--red-ink)' }} onClick={() => { close(); onDelete(type) }}>{t('Delete class')}</Button>}
  </>
}

function SlotSheet({ slot, type, setup, close, onSaved, onDelete }) {
  const [v, setV] = useState(slot || { typeId: type.id, weekday: 1, time: '07:00', instructorId: setup.staff[0]?.id || null, room: '', cap: null, from: '', until: '' })
  const set = (k, x) => setV(o => ({ ...o, [k]: x }))
  const save = () => post('/api/gym/classes/slot', { ...v, cap: v.cap || null }).then(r => { close(); onSaved(r); toast(t('Timetable saved')) }).catch(e => toast(e.message))
  return <>
    <h3>{slot ? t('Edit time') : t('Add to the timetable')}</h3>
    <div className="muted small" style={{ marginBottom: 10 }}>{type.name} · {t('{0} min', type.minutes)} · {t('{0} seats', type.cap)}</div>
    <div className="small muted" style={{ marginBottom: 6 }}>{t('Day of the week')}</div>
    <div className="chips" style={{ flexWrap: 'wrap' }}>
      {WEEKDAYS.map(([n, name]) => <button key={n} className={'chip nocap' + (v.weekday === n ? ' on' : '')} aria-pressed={v.weekday === n} onClick={() => set('weekday', n)}>{t(name)}</button>)}
    </div>
    <label className="small muted" htmlFor="sl-time" style={{ display: 'block', marginTop: 12 }}>{t('Start time')}</label>
    <TextField id="sl-time" type="time" value={v.time} onChange={e => set('time', e.target.value)} step={300} />
    <div className="small muted" style={{ margin: '12px 0 6px' }}>{t('Instructor')}</div>
    <div className="chips" style={{ flexWrap: 'wrap' }}>
      {[{ id: null, name: t('To be confirmed') }, ...setup.staff].map(x => <button key={x.id || '-'} className={'chip nocap' + (v.instructorId === x.id ? ' on' : '')} aria-pressed={v.instructorId === x.id} onClick={() => set('instructorId', x.id)}>{x.name}</button>)}
    </div>
    {!setup.staff.length && <div className="dim small" style={{ marginTop: 6 }}>{t('Invite your trainers to the gym to pick who teaches.')}</div>}
    <label className="small muted" htmlFor="sl-room" style={{ display: 'block', marginTop: 12 }}>{t('Room (optional)')}</label>
    <TextField id="sl-room" value={v.room || ''} onChange={e => set('room', e.target.value)} placeholder={type.room || t('Same as the class')} maxLength={40} />
    <div style={{ marginTop: 12 }}><Stepper label={t('Seats at this time')} value={v.cap || type.cap} step={1} decimal={false} onChange={x => set('cap', x === type.cap ? null : x)} /></div>
    <div className="row" style={{ gap: 10, marginTop: 12 }}>
      <div style={{ flex: 1 }}><label className="small muted" htmlFor="sl-from">{t('From')}</label><TextField id="sl-from" type="date" value={v.from || ''} onChange={e => set('from', e.target.value)} /></div>
      <div style={{ flex: 1 }}><label className="small muted" htmlFor="sl-until">{t('Until (optional)')}</label><TextField id="sl-until" type="date" value={v.until || ''} onChange={e => set('until', e.target.value)} /></div>
    </div>
    <Button variant="primary" style={{ marginTop: 16 }} onClick={save}>{t('Save')}</Button>
    {slot && <Button variant="ghost" style={{ marginTop: 6, color: 'var(--red-ink)' }} onClick={() => { close(); onDelete(slot) }}>{t('Take off the timetable')}</Button>}
  </>
}

const RULES = [
  ['openDays', 'Bookings open', 'days before', 1],
  ['cancelHours', 'Free cancellation up to', 'hours before', 1],
  ['maxActive', 'Upcoming bookings per member', '0 = no limit', 1],
  ['promoteHours', 'The waiting list stops moving', 'hours before', 1],
  ['remindHours', 'Reminder before the class', '0 = no reminder', 1]
]

/* ---------------- class packs ---------------- */

function MemberCredits({ id, close, onChange }) {
  const [d, setD] = useState(null)
  const [n, setN] = useState(10)
  const [unlimited, setUnlimited] = useState(false)
  const [expires, setExpires] = useState('')
  const [note, setNote] = useState('')
  const load = () => api('/api/gym/classes/credits?id=' + encodeURIComponent(id)).then(setD).catch(e => { toast(e.message); close() })
  useEffect(() => { load() }, [id])
  if (!d) return <div className="muted small">{t('Loading…')}</div>
  const add = () => post('/api/gym/classes/credits', { id, n, unlimited, expires, note }).then(v => { setD(x => ({ ...x, ...v })); setNote(''); onChange(); toast(t('Pack loaded')) }).catch(e => toast(e.message))
  const del = k => confirmSheet({ title: t('Delete this pack?'), message: t('{0}. The credits left in it are gone.', packText(k)), confirmText: t('Delete'), danger: true,
    onConfirm: () => post('/api/gym/classes/credits/delete', { id, pack: k.id }).then(v => { setD(x => ({ ...x, ...v })); onChange() }).catch(e => toast(e.message)) })
  return <>
    <div className="row" style={{ gap: 10, marginBottom: 6 }}><Avatar id={d.id} v={d.avatar} name={d.name} size={40} />
      <div><h3 className="capitalize" style={{ margin: 0 }}>{d.name}</h3><div className="muted small">{balanceText(d)}</div></div></div>
    <h4 className="sec">{t('Load a pack')}</h4>
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="row between" style={{ gap: 12 }}>
        <div style={{ minWidth: 0 }}><div>{t('Unlimited classes')}</div><div className="dim small">{t('Any class, as many as the booking rules allow, until it expires.')}</div></div>
        <Switch checked={unlimited} onChange={setUnlimited} label={t('Unlimited classes')} />
      </div>
      {!unlimited && <Stepper label={t('Classes')} value={n} step={1} decimal={false} onChange={x => setN(Math.max(1, Math.min(200, x)))} />}
      <div className="row" style={{ gap: 10 }}>
        <div style={{ flex: 1 }}><label className="small muted" htmlFor="pk-exp">{t('Expires (optional)')}</label><TextField id="pk-exp" type="date" value={expires} onChange={e => setExpires(e.target.value)} /></div>
        <div style={{ flex: 1 }}><label className="small muted" htmlFor="pk-note">{t('Note (optional)')}</label><TextField id="pk-note" value={note} onChange={e => setNote(e.target.value)} placeholder={t('Monthly plan')} maxLength={60} /></div>
      </div>
      <Button variant="primary" icon="plus" onClick={add}>{unlimited ? t('Load unlimited classes') : n === 1 ? t('Load 1 class') : t('Load {0} classes', n)}</Button>
    </div>
    <div className="dim small" style={{ margin: '8px 2px 0' }}>{t('Nothing is charged in the app: load what the member paid at the desk.')}</div>
    {d.packs.length > 0 && <>
      <h4 className="sec">{t('Packs')}</h4>
      {d.packs.map((k, i) => <div key={k.id} className="row between small" style={{ gap: 10, padding: '6px 0', borderTop: i ? '1px solid var(--sep)' : 'none', opacity: k.expired || !k.left ? 0.6 : 1 }}>
        <span style={{ minWidth: 0 }}>{packText(k)}{k.note && <span className="dim" style={{ display: 'block' }}>{k.note}</span>}</span>
        <button className="iconbtn" onClick={() => del(k)} aria-label={t('Delete this pack')}><Icon name="trash" /></button></div>)}
    </>}
  </>
}

function Packs({ rules, onRules }) {
  const [d, setD] = useState(null)
  const [q, setQ] = useState('')
  const load = () => api('/api/gym/classes/credits').then(setD).catch(e => toast(e.message))
  useEffect(() => { load() }, [rules.useCredits])
  if (!rules.useCredits) return <div className="card">
    <div style={{ fontWeight: 600 }}>{t('Class packs')}</div>
    <div className="muted small" style={{ margin: '4px 0 12px' }}>{t('Sell packs of classes at the desk (10 classes, a monthly plan…) and load them here. Each booking uses credits; cancelling in time gives them back. Nothing is charged in the app.')}</div>
    <Button variant="primary" onClick={() => onRules({ ...rules, useCredits: 1 })}>{t('Use class packs')}</Button>
  </div>
  if (!d) return <div className="muted small">{t('Loading…')}</div>
  const ql = q.trim().toLowerCase()
  const list = d.members.filter(m => !ql || m.name.toLowerCase().includes(ql))
  const open = m => openSheet(close => <MemberCredits id={m.id} close={close} onChange={load} />)
  return <>
    <SearchField value={q} onChange={e => setQ(e.target.value)} onClear={() => setQ('')} placeholder={t('Search members')} aria-label={t('Search members')} />
    <div style={{ height: 8 }} />
    {!d.members.length && <div className="empty small">{t('No members yet.')}</div>}
    {list.map(m => <button key={m.id} className="card row between" style={{ width: '100%', gap: 10, textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: '10px 14px' }} onClick={() => open(m)}>
      <span className="row" style={{ gap: 10, minWidth: 0 }}><Avatar id={m.id} v={m.avatar} name={m.name} size={32} /><span className="capitalize" style={{ overflowWrap: 'anywhere' }}>{m.name}</span></span>
      <span className={'tag nocap' + (m.unlimited ? ' ok' : m.left ? '' : ' warn')} style={{ flex: 'none' }}>{m.unlimited ? t('Unlimited') : creditsText(m.left)}</span></button>)}
  </>
}

export default function GymClasses() {
  const nav = useNavigate()
  const [tab, setTab] = useState('day')
  const [setup, setSetup] = useState(null)
  const [week, setWeek] = useState(null)
  const [day, setDay] = useState(null)
  const [rules, setRules] = useState(null)
  const loadSetup = () => api('/api/gym/classes').then(v => { setSetup(v); setRules(v.rules) }).catch(e => toast(e.message))
  const loadWeek = () => api('/api/classes?days=14').then(v => { setWeek(v); setDay(cur => cur || v.today) }).catch(e => toast(e.message))
  useEffect(() => { loadSetup(); loadWeek() }, [])
  const saved = v => { setSetup(v); setRules(v.rules); loadWeek() }

  const head = <div className="hdr">
    <button className="iconbtn" onClick={() => nav(-1)} aria-label={t('Back')}><Icon name="chevronLeft" /></button>
    <div style={{ flex: 1, marginLeft: 8, minWidth: 0 }}><h1 style={{ margin: 0 }}>{t('Classes')}</h1>{week?.gym && <div className="sub capitalize">{week.gym.name}</div>}</div>
  </div>
  if (!setup || !week) return <div>{head}<div className="muted small">{t('Loading…')}</div></div>

  const newType = () => openSheet(close => <TypeSheet rules={setup.rules} close={close} onSaved={saved} />)
  const editType = type => openSheet(close => <TypeSheet type={type} rules={setup.rules} close={close} onSaved={saved} onDelete={deleteType} />)
  const deleteType = type => confirmSheet({ title: t('Delete {0}?', type.name), message: t('Only a class with nothing on the timetable can be deleted.'), confirmText: t('Delete'), danger: true,
    onConfirm: () => post('/api/gym/classes/type/delete', { id: type.id }).then(saved).catch(e => toast(e.message)) })
  const addSlot = type => openSheet(close => <SlotSheet type={type} setup={setup} close={close} onSaved={saved} />)
  const editSlot = (slot, type) => openSheet(close => <SlotSheet slot={slot} type={type} setup={setup} close={close} onSaved={saved} onDelete={deleteSlot} />)
  const deleteSlot = slot => confirmSheet({ title: t('Take this time off the timetable?'), message: t('Classes still to come at this time disappear, and everyone booked or waiting gets a notification. Past attendance is kept.'), confirmText: t('Take off'), danger: true,
    onConfirm: () => post('/api/gym/classes/slot/delete', { id: slot.id }).then(v => { saved(v); toast(t('Taken off the timetable')) }).catch(e => toast(e.message)) })
  const saveRules = (r = rules) => post('/api/gym/classes/rules', r).then(v => { saved(v); toast(t('Rules saved')) }).catch(e => toast(e.message))
  const staffName = id => setup.staff.find(x => x.id === id)?.name
  const days = Array.from({ length: 14 }, (_, i) => addDays(week.today, i))
  const list = week.sessions.filter(s => s.date === day)
  const byWeekday = n => setup.slots.filter(s => s.weekday === n).sort((a, b) => a.time.localeCompare(b.time))

  return <div>
    {head}
    <Segmented options={[{ value: 'day', label: t('Day by day') }, { value: 'week', label: t('Timetable') }, { value: 'packs', label: t('Packs') }, { value: 'rules', label: t('Rules') }]} value={tab} onChange={setTab} />
    <div style={{ height: 12 }} />

    {tab === 'day' && <>
      <div className="chips edge" style={{ marginBottom: 10 }}>
        {days.map(x => <button key={x} className={'chip nocap' + (day === x ? ' on' : '')} aria-pressed={day === x} onClick={() => setDay(x)}>
          {x === week.today ? t('Today') : new Date(x + 'T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'short', day: 'numeric' })}</button>)}
      </div>
      <div className="small muted" style={{ margin: '0 2px 8px', textTransform: 'capitalize' }}>{dayLabel(day, week.today)}</div>
      {list.length === 0
        ? <div className="empty small"><div className="ico"><Icon name="calendar" /></div>{setup.slots.length ? t('No classes this day.') : t('Nothing on the timetable yet. Create a class and give it a time in Timetable.')}</div>
        : list.map(s => <SessionCard key={s.key} s={s} onOpen={x => rosterSheet(x.key, { staff: setup.staff, onChange: loadWeek })} />)}
    </>}

    {tab === 'week' && <>
      {setup.types.length === 0 && <div className="empty small"><div className="ico"><Icon name="calendar" /></div>{t('Start by creating the classes your gym offers: Spinning, Yoga, Functional… Then give each one its days and times.')}</div>}
      {setup.types.map(type => <div key={type.id} className="card">
        <div className="row between" style={{ gap: 10 }}>
          <button style={{ background: 'none', border: 0, padding: 0, color: 'inherit', font: 'inherit', textAlign: 'left', minWidth: 0, flex: 1, minHeight: 44 }} onClick={() => editType(type)}>
            <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ overflowWrap: 'anywhere' }}>{type.name}</span><Icon name="pencil" className="dim" style={{ fontSize: 13, flex: 'none' }} /></div>
            <div className="dim" style={{ fontSize: '.75rem' }}>{[t('{0} min', type.minutes), t('{0} seats', type.cap), type.room, type.spots ? t('spots') : null, setup.rules.useCredits ? creditsText(type.cost ?? 1) : null].filter(Boolean).join(' · ')}</div>
          </button>
          <Button size="sm" icon="plus" style={{ margin: 0 }} onClick={() => addSlot(type)}>{t('Add time')}</Button>
        </div>
        {setup.slots.filter(s => s.typeId === type.id).sort((a, b) => ((a.weekday + 6) % 7) - ((b.weekday + 6) % 7) || a.time.localeCompare(b.time)).map(s =>
          <button key={s.id} className="row between small" style={{ width: '100%', gap: 10, padding: '10px 0', borderTop: '1px solid var(--sep)', background: 'none', border: 0, borderTopStyle: 'solid', color: 'inherit', font: 'inherit', textAlign: 'left', minHeight: 44 }} onClick={() => editSlot(s, type)}>
            <span style={{ minWidth: 0 }}><b style={{ whiteSpace: 'nowrap' }}>{weekdayName(s.weekday)} {s.time}</b>
              <span className="muted" style={{ display: 'block', fontSize: '.8rem' }}>{[staffName(s.instructorId) || t('To be confirmed'), s.room, s.cap ? t('{0} seats', s.cap) : null, s.until ? t('until {0}', s.until) : null].filter(Boolean).join(' · ')}</span></span>
            <Icon name="chevronRight" className="dim" style={{ flex: 'none' }} />
          </button>)}
      </div>)}
      <Button variant="primary" icon="plus" onClick={newType}>{t('New class')}</Button>
      {setup.slots.length > 0 && <>
        <h4 className="sec">{t('The week at a glance')}</h4>
        <div className="card" style={{ padding: '4px 14px' }}>
          {WEEKDAYS.filter(([n]) => byWeekday(n).length).map(([n, name], i) => <div key={n} className="small" style={{ padding: '8px 0', borderTop: i ? '1px solid var(--sep)' : 'none' }}>
            <b>{t(name)}</b><div className="muted">{byWeekday(n).map(s => `${s.time} ${setup.types.find(x => x.id === s.typeId)?.name || ''}`).join(' · ')}</div></div>)}
        </div>
      </>}
    </>}

    {tab === 'packs' && <Packs rules={setup.rules} onRules={saveRules} />}

    {tab === 'rules' && rules && <>
      <div className="card" style={{ display: 'grid', gap: 12 }}>
        {RULES.map(([k, label, unit, step]) => <div key={k}>
          <Stepper label={t(label)} unit={t(unit)} value={rules[k]} step={step} decimal={false} onChange={x => setRules(r => ({ ...r, [k]: x }))} />
        </div>)}
        <div className="row between" style={{ gap: 12 }}>
          <div style={{ minWidth: 0 }}><div>{t('Use class packs')}</div><div className="dim small">{t('Each booking uses credits the gym loads in Packs.')}</div></div>
          <Switch checked={!!rules.useCredits} onChange={x => setRules(r => ({ ...r, useCredits: x ? 1 : 0 }))} label={t('Use class packs')} />
        </div>
      </div>
      <div className="dim small" style={{ margin: '0 2px 12px' }}>
        {t('When a seat frees up, the first person on the waiting list gets it automatically and a notification. Close to the start the list stops moving, so nobody is put into a class they stopped planning on. Late cancels and no-shows are counted for each member; nothing is charged.')}
      </div>
      <Button variant="primary" onClick={() => saveRules()}>{t('Save rules')}</Button>
    </>}
  </div>
}
