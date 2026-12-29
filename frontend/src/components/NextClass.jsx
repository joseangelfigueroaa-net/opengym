import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { dayLabel } from '../lib/classes.js'
import Icon from './Icon.jsx'

// On Today, for a gym member: the next class they hold a seat (or a place in line) for, or a way
// into the timetable when they have none. Nothing at all when the gym runs no classes.
export default function NextClass() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  const [d, setD] = useState(null)
  const member = user?.gym?.role === 'member'
  useEffect(() => { if (member) api('/api/classes?days=14').then(setD).catch(() => {}) }, [member])
  if (!member || !d?.sessions?.length) return null
  const next = d.sessions.find(s => s.mine && !s.started && !s.cancelled)
  return <div className="card tappable row between" style={{ gap: 12, cursor: 'pointer' }} onClick={() => nav('/classes')}>
    <div style={{ minWidth: 0 }}>
      <div className="small muted">{t('Classes')}</div>
      {next ? <>
        <div style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{next.name} · <span style={{ textTransform: 'lowercase' }}>{dayLabel(next.date, d.today)}</span> {next.time}</div>
        <div className="dim" style={{ fontSize: '.75rem' }}>{next.mine === 'waiting' ? t('Waiting list: number {0}', next.position) : [next.instructor?.name, next.room].filter(Boolean).join(' · ') || t('You have a seat')}</div>
      </> : <>
        <div style={{ fontWeight: 600 }}>{t('Book a class')}</div>
        <div className="dim" style={{ fontSize: '.75rem' }}>{t('See the timetable of {0}', d.gym.name)}</div>
      </>}
    </div>
    <Icon name="chevronRight" className="dim" />
  </div>
}
