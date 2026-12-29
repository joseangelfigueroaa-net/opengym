import { useLocation, useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { effectiveRoutine } from '../lib/history.js'
import { todayISO } from '../lib/format.js'
import { t } from '../lib/i18n.js'
import { useMyTrainer, useUnread, trainerLed, assignedFor } from '../lib/trainer.js'
import { useUI } from '../store/useUI.js'
import Icon from './Icon.jsx'

// Two tab bars, one per role (Trainnery). A trainer works with clients: Clients, Chat, Content,
// Knowledge, Profile (Settings opens from there). A client trains and logs: Today, Log, Start, Progress, and Chat when they have a
// trainer (otherwise Classes for a gym member, Exercises for everyone else; a member with a trainer reaches Classes from Today). Plan and the exercise library stay one tap away from Today.
export default function TabBar({ onStart }) {
  const nav = useNavigate()
  const loc = useLocation()
  const S = useStore(s => s.S)
  const user = useStore(s => s.user)
  const isGuest = useStore(s => s.isGuest())
  const isTrainer = !!user?.trainer
  const trainer = useMyTrainer(!!user && !isTrainer)
  const unread = useUnread(!!user && (isTrainer || !!trainer))
  if (!user && !isGuest) return null

  const path = loc.pathname
  const Tab = ({ on, icon, to, label, badge }) => (
    <button className={on ? 'on' : ''} onClick={() => nav(to)} aria-current={on ? 'page' : undefined}>
      <span className="tab-ic"><Icon name={icon} />{badge > 0 && <span className="badge" aria-label={t('{0} unread messages', badge)}>{badge > 9 ? '9+' : badge}</span>}</span>
      <span>{label}</span>
    </button>
  )

  const owner = user?.gym?.role === 'owner'
  // a gym owner who doesn't train anyone: the gym and their settings
  if (owner && !isTrainer) return (
    <nav id="tabbar" aria-label={t('Sections')}>
      <Tab on={path === '/gym'} icon="dumbbell" to="/gym" label={t('Gym')} />
      <Tab on={path.startsWith('/gym/classes') || path === '/classes'} icon="calendar" to="/gym/classes" label={t('Classes')} />
      <Tab on={path.startsWith('/trainer/content')} icon="library" to="/trainer/content" label={t('Content')} />
      <Tab on={path.startsWith('/knowledge')} icon="lightbulb" to="/knowledge" label={t('Knowledge')} />
      <Tab on={path === '/settings' || path === '/admin'} icon="gear" to="/settings" label={t('Settings')} />
    </nav>
  )

  if (isTrainer) return (
    <nav id="tabbar" aria-label={t('Sections')}>
      <Tab on={path === '/trainer' || path.startsWith('/trainer/c/')} icon="person" to="/trainer" label={t('Clients')} />
      <Tab on={path.startsWith('/trainer/chat')} icon="chat" to="/trainer/chat" label={t('Chat')} badge={unread} />
      <Tab on={path.startsWith('/trainer/content')} icon="library" to="/trainer/content" label={t('Content')} />
      {owner || (user.gym?.role === 'trainer' && (user.gym.perms || []).includes('members'))
        ? <Tab on={path === '/gym'} icon="dumbbell" to="/gym" label={t('Gym')} />
        : <Tab on={path.startsWith('/knowledge')} icon="lightbulb" to="/knowledge" label={t('Knowledge')} />}
      <Tab on={path === '/trainer/profile' || path === '/settings' || path === '/admin'} icon="personCircle" to="/trainer/profile" label={t('Profile')} />
    </nav>
  )

  const cur = path.split('/')[1] || 'home'
  const startWorkout = () => {
    // a client starts only the workout their trainer assigned for today
    if (!S.active && trainerLed(user)) {
      const r = assignedFor(S, todayISO())
      if (r) onStart(r.id); else useUI.getState().toast(t('Your trainer has not assigned a workout for today.'))
      return
    }
    if (!S.active) {
      const r = effectiveRoutine(S, todayISO())
      if (r && r.ex.length) { onStart(r.id); return }
    }
    nav('/workout')
  }
  return (
    <nav id="tabbar" aria-label={t('Sections')}>
      <Tab on={['home', 'settings', 'plan', 'content', 'knowledge', 'my-trainer'].includes(cur)} icon="house" to="/home" label={t('Today')} />
      <Tab on={cur === 'log'} icon="plus" to="/log" label={t('Log')} />
      {/* a client whose trainer has nothing assigned today sees the button quiet, not promising a workout */}
      <button className={'start' + (S.active ? ' rec' : '') + (!S.active && trainerLed(user) && !assignedFor(S, todayISO()) ? ' idle' : '')}
        onClick={startWorkout} aria-label={!S.active && trainerLed(user) && !assignedFor(S, todayISO()) ? t('No workout assigned today') : undefined}>
        <span className="cir"><Icon name={S.active ? 'play' : 'dumbbell'} /></span>
        <span>{S.active ? t('Resume') : t('Start')}</span>
      </button>
      <Tab on={cur === 'stats' || cur === 'history'} icon="chart" to="/stats" label={t('Progress')} />
      {trainer
        ? <Tab on={cur === 'chat'} icon="chat" to="/chat" label={t('Chat')} badge={unread} />
        : user?.gym?.role === 'member'
          ? <Tab on={cur === 'classes'} icon="calendar" to="/classes" label={t('Classes')} />
          : <Tab on={cur === 'library'} icon="list" to="/library" label={t('Exercises')} />}
    </nav>
  )
}
