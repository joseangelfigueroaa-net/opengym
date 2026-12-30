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
  const sub = next
    ? [dayLabel(next.date, d.today).toLowerCase() + ' ' + next.time,
       next.mine === 'waiting' ? t('Waiting list: number {0}', next.position) : [next.instructor?.name, next.room].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')
    : t('See the timetable of {0}', d.gym.name)
  return <button className="lrow tap" onClick={() => nav('/classes')}>
    <span className="lrow-i" style={{ '--tint': 'var(--indigo)' }}><Icon name="calendar" /></span>
    <div className="lrow-m">
      <span className="lrow-t" style={{ overflowWrap: 'anywhere' }}>{next ? next.name : t('Book a class')}</span>
      <span className="lrow-s">{sub}</span>
    </div>
    <Icon name="chevronRight" className="lrow-c" />
  </button>
}
