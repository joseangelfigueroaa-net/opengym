import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { todayISO } from '../lib/format.js'
import Icon from './Icon.jsx'

// A gym member says "I'm here" once a day. The gym counts it as attendance, so someone who comes
// in without logging anything in the app is not taken for someone who stopped coming.
export default function GymCheckIn() {
  const user = useStore(s => s.user)
  const toast = useUI(s => s.toast)
  const [v, setV] = useState(null)
  const [busy, setBusy] = useState(false)
  const member = user?.gym?.role === 'member'
  useEffect(() => {
    if (!member) return
    api('/api/me/gym/visit?d=' + todayISO()).then(setV).catch(() => {})
  }, [member])
  if (!member || !v?.member) return null

  const checkIn = () => {
    setBusy(true)
    api('/api/gym/checkin', { method: 'POST', body: JSON.stringify({ d: todayISO() }) })
      .then(r => { setV({ ...v, inToday: true, visits30: v.visits30 + (r.already ? 0 : 1) }); toast(t('Check-in recorded at {0}', r.gym.name)) })
      .catch(e => toast(e.message))
      .finally(() => setBusy(false))
  }

  // a row of Today's "your gym" list: what to do on the left, the one action on the right
  return <div className="lrow">
    <span className="lrow-i" style={{ '--tint': 'var(--green)' }}><Icon name={v.inToday ? 'checkCircle' : 'house'} /></span>
    <div className="lrow-m">
      <span className="lrow-t">{v.inToday ? t('You checked in today') : t('At the gym?')}</span>
      <span className="lrow-s">{v.visits30 === 1 ? t('1 visit in the last 30 days') : t('{0} visits in the last 30 days', v.visits30)}</span>
    </div>
    {v.inToday
      ? <Icon name="check" className="lrow-k" />
      : <button className="pill" disabled={busy} onClick={checkIn}>{t("I'm here")}</button>}
  </div>
}
