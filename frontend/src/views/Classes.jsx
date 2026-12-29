import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { post, addDays, dayShort, dayLabel, creditsText } from '../lib/classes.js'
import { confirmSheet } from '../sheets.jsx'
import { SessionCard, rosterSheet, bookSession, classSheet, packsSheet } from '../components/ClassParts.jsx'
import Icon from '../components/Icon.jsx'

// The gym's class timetable (Trainnery). A member books a seat, joins the waiting list when a
// class is full, and cancels; the list fills itself when a seat frees up. Staff see the same
// timetable and open a class's list from here. Two weeks ahead; what isn't open for booking yet
// says when it opens.
const DAYS = 14

export default function Classes() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  const toast = useUI(s => s.toast)
  const [d, setD] = useState(null)
  const [day, setDay] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = () => api('/api/classes?days=' + DAYS).then(v => { setD(v); setDay(cur => cur || v.today) }).catch(e => toast(e.message))
  useEffect(() => { load() }, [])

  const head = <div className="hdr">
    <div style={{ flex: 1, minWidth: 0 }}><h1 style={{ margin: 0 }}>{t('Classes')}</h1>{d?.gym && <div className="sub capitalize">{d.gym.name}</div>}</div>
    {d?.manage && <button className="iconbtn" onClick={() => nav('/gym/classes')} aria-label={t('Manage classes')}><Icon name="gear" /></button>}
  </div>
  if (!d) return <div>{head}<div className="muted small">{t('Loading…')}</div></div>
  if (!d.gym) return <div>{head}<div className="empty small">{t('Classes are booked through your gym. When you join a gym on Trainnery, its timetable shows up here.')}</div></div>

  const mine = d.sessions.filter(s => s.mine && !s.started)
  const days = Array.from({ length: DAYS }, (_, i) => addDays(d.today, i))
  const count = Object.fromEntries(days.map(x => [x, d.sessions.filter(s => s.date === x).length]))
  const list = d.sessions.filter(s => s.date === day)
  const staffView = !d.member
  const canOpen = s => d.manage || s.instructor?.id === user?.id

  const act = s => {
    const go = (url, msg) => { setBusy(true); return post(url, { key: s.key }).then(r => { toast(typeof msg === 'function' ? msg(r) : msg); return load() }).catch(e => toast(e.message)).finally(() => setBusy(false)) }
    if (s.mine === 'waiting') return go('/api/classes/cancel', t('You left the waiting list'))
    if (s.mine === 'booked') return confirmSheet({
      title: t('Cancel your seat?'),
      message: s.lateIfCancelled
        ? t('It is less than {0} hours to the class: this counts as a late cancel. Your seat goes to the first person waiting.', d.rules.cancelHours)
        : t('Your seat goes to the first person on the waiting list.'),
      ...(s.cost > 0 ? { message: (s.lateIfCancelled ? t('It is less than {0} hours to the class: this counts as a late cancel and the credit is not given back.', d.rules.cancelHours) : t('Your credit comes back and your seat goes to the first person waiting.')) } : {}),
      confirmText: t('Cancel my seat'), danger: s.lateIfCancelled,
      onConfirm: () => go('/api/classes/cancel', r => r.late ? t('Seat cancelled (late cancel)') : t('Seat cancelled'))
    })
    setBusy(true)
    return bookSession(s).then(load).catch(e => toast(e.message)).finally(() => setBusy(false))
  }
  const open = s => classSheet(s, { onChange: load })

  return <div>
    {head}
    {d.credits && <button className="card row between" style={{ width: '100%', gap: 10, textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer' }} onClick={() => packsSheet(d.credits)}>
      <span><span className="small muted">{t('Class credits')}</span><b style={{ display: 'block', fontSize: 20 }}>{creditsText(d.credits.left)}</b></span>
      <Icon name="chevronRight" className="dim" /></button>}
    {d.member && (d.misses?.late || d.misses?.noshow) ? <div className="dim small" style={{ margin: '-4px 2px 10px' }}>
      {t('In the last 60 days: {0} late cancels and {1} no-shows.', d.misses.late, d.misses.noshow)}</div> : null}

    {mine.length > 0 && <>
      <h4 className="sec" style={{ marginTop: 0 }}>{t('Your classes')}</h4>
      {mine.map(s => <div key={s.key}>
        <div className="dim small" style={{ margin: '0 2px 4px' }}>{dayLabel(s.date, d.today)}</div>
        <SessionCard s={s} onAct={act} busy={busy} onOpen={open} />
      </div>)}
    </>}

    <h4 className="sec" style={mine.length ? null : { marginTop: 0 }}>{t('Timetable')}</h4>
    <div className="chips edge" role="tablist" aria-label={t('Day')} style={{ marginBottom: 10 }}>
      {days.map(x => { const { wd, n } = dayShort(x); return <button key={x} role="tab" aria-selected={day === x}
        className={'chip nocap' + (day === x ? ' on' : '')} style={{ flexDirection: 'column', minWidth: 52, padding: '6px 10px', lineHeight: 1.15, opacity: count[x] ? 1 : 0.55 }}
        onClick={() => setDay(x)}><span style={{ fontSize: '.72rem', textTransform: 'capitalize' }}>{x === d.today ? t('Today') : wd}</span><b style={{ fontSize: 17 }}>{n}</b></button> })}
    </div>
    <div className="small muted" style={{ margin: '0 2px 8px', textTransform: 'capitalize' }}>{dayLabel(day, d.today)}</div>
    {list.length === 0 ? <div className="empty small"><div className="ico"><Icon name="calendar" /></div>{t('No classes this day.')}</div>
      : list.map(s => <SessionCard key={s.key} s={s} busy={busy} onAct={d.member ? act : null}
        onOpen={staffView ? (canOpen(s) ? x => rosterSheet(x.key, { onChange: load }) : null) : open} />)}
    {d.member && <div className="dim small" style={{ margin: '14px 2px' }}>
      {t('Bookings open {0} days ahead. Cancel up to {1} hours before the class; later counts as a late cancel. If a class is full, join the waiting list: when a seat frees up it is yours and you get a notification.', d.rules.openDays, d.rules.cancelHours)}
    </div>}
  </div>
}
