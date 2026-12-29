import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { fmtDate, fmtNum } from '../lib/format.js'
import { t } from '../lib/i18n.js'
import { shareInvite, statusTag } from '../lib/trainer.js'
import { confirmSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'
import { LogoMark } from '../components/Logo.jsx'
import Avatar from '../components/Avatar.jsx'
import { Button, SearchField } from '../components/ui.jsx'

// A trainer's home: who needs attention, their seats, the links still waiting to be used, and
// the clients who joined. Guarded server-side too — every call here 403s for an account
// without the trainer role.

const PLAN = { free: 'Free', silver: 'Silver', gold: 'Gold', platinum: 'Platinum' }
// Who needs a look first: inactive, then stalled, then new, then on track; ties by name.
const RANK = { inactive: 0, stalled: 1, new: 2, ok: 3 }
const FILTERS = [['all', 'All'], ['look', 'Need a look'], ['unread', 'Unread'], ['new', 'No activity yet']]
const needsLook = c => c.status?.code === 'inactive' || c.status?.code === 'stalled'
const MATCH = { all: () => true, look: needsLook, unread: c => c.unread > 0, new: c => c.status?.code === 'new' }

export default function Trainer() {
  const nav = useNavigate()
  const user = useStore(s => s.user)
  const toast = useUI(s => s.toast)
  const [d, setD] = useState(null)
  const [filter, setFilter] = useState('all')
  const [q, setQ] = useState('')

  const load = () => api('/api/trainer/clients').then(setD).catch(e => toast(e.message))
  // Keyed on the role, not on mount: the cached profile may predate an admin granting it, and
  // boot's /api/me fills it in a moment after this screen first renders.
  useEffect(() => { if (user?.trainer) load() }, [!!user?.trainer])
  if (!user?.trainer) return null

  const full = d && d.seats.clients + d.seats.open >= d.seats.limit
  // at a gym: a client for the gym (the gym pays) or one of their own (their plan)
  const invite = (forGym = false) => api('/api/trainer/invite', { method: 'POST', body: JSON.stringify({ forGym }) })
    .then(async ({ invite }) => { load(); const msg = await shareInvite(invite.token); if (msg) toast(msg) })
    .catch(e => toast(e.message))
  const reshare = token => shareInvite(token).then(msg => msg && toast(msg))
  const revoke = token => confirmSheet({
    title: t('Cancel this invite?'),
    message: t('The link stops working at once and its seat is freed. Anyone you already sent it to will need a new one.'),
    confirmText: t('Cancel invite'), danger: true,
    onConfirm: () => api('/api/trainer/invite/revoke', { method: 'POST', body: JSON.stringify({ token }) })
      .then(() => { toast(t('Invite cancelled')); load() }).catch(e => toast(e.message))
  })

  const clients = d ? [...d.clients].sort((a, b) => (RANK[a.status?.code] ?? 9) - (RANK[b.status?.code] ?? 9) || a.name.localeCompare(b.name)) : []
  const count = code => clients.filter(c => c.status?.code === code).length
  const unread = clients.reduce((n, c) => n + (c.unread || 0), 0)
  const ql = q.trim().toLowerCase()
  const shown = clients.filter(MATCH[filter]).filter(c => !ql || c.name.toLowerCase().includes(ql))
  // the gym tag only tells something apart when the trainer has both kinds of clients
  const mixed = clients.some(c => c.gym) && clients.some(c => !c.gym)

  return <div>
    <div className="hdr">
      <LogoMark size={34} />
      <div style={{ flex: 1, marginLeft: 10 }}><h1 style={{ margin: 0 }}>{t('Your clients')}</h1>
        <div className="sub">{d ? (d.gym ? t('{0} from {1}', d.seats.gym, d.gym.name) + ' · ' : '') + t('{0} of {1} own clients on your {2} plan', d.seats.clients + d.seats.open, d.seats.limit, PLAN[d.seats.plan]) : t('Loading…')}</div></div>
      <div className="row" style={{ gap: 8 }}>
        {/* a trainer at a gym sees its classes: the ones they teach open their list */}
        {user?.gym && user.gym.role !== 'member' && <button className="iconbtn" onClick={() => nav('/classes')} aria-label={t('Classes')}><Icon name="calendar" /></button>}
      </div>
    </div>

    {d && clients.length > 0 && <div className="tiles" style={{ marginBottom: 12 }}>
      <div className="tile"><div className="l">{t('Clients')}</div><div className="v">{clients.length}</div></div>
      <div className="tile"><div className="l">{t('On track')}</div><div className="v">{count('ok')}</div></div>
      <button className="tile" style={{ textAlign: 'left' }} onClick={() => setFilter('look')}><div className="l">{t('Need a look')}</div><div className="v" style={{ color: count('inactive') + count('stalled') ? 'var(--orange-ink)' : undefined }}>{count('inactive') + count('stalled')}</div></button>
      <button className="tile" style={{ textAlign: 'left' }} onClick={() => setFilter('unread')}><div className="l">{t('Unread messages')}</div><div className="v" style={{ color: unread ? 'var(--acc-ink)' : undefined }}>{unread}</div></button>
    </div>}

    <div className="cols">
      <div>
        <h4 className="sec" style={{ marginTop: 0 }}>{t('Clients')}</h4>
        {clients.length > 5 && <SearchField value={q} onChange={e => setQ(e.target.value)} onClear={() => setQ('')} placeholder={t('Search clients')} aria-label={t('Search clients')} />}
        {clients.length > 0 && <div className="chips" style={{ margin: '10px 0' }}>
          {FILTERS.map(([v, label]) => <button key={v} className={'chip nocap' + (filter === v ? ' on' : '')} aria-pressed={filter === v} onClick={() => setFilter(v)}>{t(label)}</button>)}
        </div>}
        {!d ? <div className="muted small">{t('Loading…')}</div>
          : clients.length && !shown.length ? <div className="empty small">{t('Nobody here.')}</div>
          : clients.length ? <div className="card" style={{ padding: '4px 14px' }}>
            {shown.map((c, n) => {
              const st = statusTag(c.status)
              return <button key={c.id} className="row between" onClick={() => nav('/trainer/c/' + c.id)}
                style={{ width: '100%', padding: '11px 0', borderTop: n ? '1px solid var(--sep)' : 'none', background: 'none', textAlign: 'left', color: 'inherit', gap: 10 }}>
                <Avatar id={c.id} v={c.avatar} name={c.name} size={40} />
                <div style={{ minWidth: 0, flex: 1 }}><div className="pname capitalize" dir="auto">{c.name}</div>
                  <div className="dim" style={{ fontSize: '.75rem' }}>
                    {c.lastWorkout ? t('Last workout {0}', fmtDate(c.lastWorkout)) : t('No workouts yet')}
                    {c.weight != null && ' · ' + fmtNum(c.weight) + ' ' + c.unit}
                    {c.adherence != null && ' · ' + t('Plan {0}%', c.adherence)}
                  </div></div>
                <div className="row" style={{ gap: 8, flexShrink: 0 }}>
                  {mixed && c.gym && <span className="tag nocap">{t('Gym')}</span>}
                  {c.unread > 0 && <span className="tag unread nocap" aria-label={t('{0} unread messages', c.unread)}><Icon name="chat" /> {c.unread}</span>}
                  {c.status?.code !== 'ok' && <span className={'tag nocap ' + st.cls}>{st.text}</span>}
                  <Icon name="chevronRight" className="dim" />
                </div>
              </button>
            })}
          </div>
          : <div className="empty small">{t('No clients yet. Invite your first one with the button on the right.')}</div>}
      </div>

      <div>
        <h4 className="sec" style={{ marginTop: 0 }}>{t('Invite')}</h4>
        <div className="card">
          {d?.gym && <>
            <Button variant="primary" icon="link" onClick={() => invite(true)}>{t('Invite a client for {0}', d.gym.name)}</Button>
            <div className="dim small" style={{ margin: '8px 0 12px' }}>{t('They join the gym as a member, assigned to you. The gym pays for them.')}</div>
          </>}
          <Button variant={d?.gym ? 'plain' : 'primary'} icon="link" onClick={() => invite(false)} disabled={!d || full}>{d?.gym ? t('Invite a client of your own') : t('Invite a client')}</Button>
          <div className="dim small" style={{ marginTop: 8 }}>
            {full ? t('Your plan is full. Remove a client or cancel an open invite to free a seat.')
              : d?.gym ? t('Outside the gym, on your own plan. The gym doesn’t see them.')
              : t('Send the link by WhatsApp or email. It works once and expires in {0} days.', d ? d.inviteDays : 14)}
          </div>
          {d?.invites.map(i => <div key={i.token} className="row between" style={{ padding: '9px 2px', borderTop: '1px solid var(--sep)', marginTop: 8 }}>
            <div><div className="small" style={{ fontWeight: 600 }}>{i.forGym ? t('Gym client, waiting') : t('Waiting to be accepted')}</div>
              <div className="dim" style={{ fontSize: '.75rem' }}>{t('Created {0}', fmtDate(i.created.slice(0, 10)))}</div></div>
            <div className="row" style={{ gap: 6 }}>
              {/* 44px: these sit side by side on a phone, the one place a mis-tap cancels a link */}
              <button className="iconbtn" style={{ width: 44, height: 44, fontSize: 17 }} onClick={() => reshare(i.token)} aria-label={t('Share again')}><Icon name="link" /></button>
              <button className="iconbtn" style={{ width: 44, height: 44, fontSize: 17, color: 'var(--red-ink)' }} onClick={() => revoke(i.token)} aria-label={t('Cancel invite')}><Icon name="trash" /></button>
            </div>
          </div>)}
        </div>
      </div>
    </div>
  </div>
}
