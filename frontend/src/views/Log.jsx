import { useEffect, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { fmtDate, fmtNum, todayISO } from '../lib/format.js'
import { RECORD_KINDS, MEASURE_ZONES, MACROS, recordText, deleteRecord, useMyTrainer, recordKindsFor } from '../lib/trainer.js'
import { useFeatures } from '../lib/features.js'
import { confirmSheet } from '../sheets.jsx'
import { recordSheet } from '../components/RecordSheet.jsx'
import LineChart from '../components/LineChart.jsx'
import HealthSyncSoon from '../components/HealthSyncSoon.jsx'
import Reactions from '../components/Reactions.jsx'
import MealComments from '../components/MealComments.jsx'
import ProgressPhotos from '../components/ProgressPhotos.jsx'
import Icon from '../components/Icon.jsx'
import { useSocial } from '../lib/social.js'

// The client's "Log" tab: one tap per thing to note down — weight, body fat, measurements,
// steps, sleep, a meal — and the list of what's been logged, by them or by their trainer.
// Until Apple Health / Health Connect sync arrives, this is how those numbers get in.

const TINTS = ['var(--purple)', 'var(--orange)', 'var(--blue)', 'var(--green)', 'var(--indigo)', 'var(--teal)', 'var(--pink)']

export default function Log() {
  const user = useStore(s => s.user)
  const S = useStore(s => s.S)
  const toast = useUI(s => s.toast)
  const [recs, setRecs] = useState(null)
  const [today, setToday] = useState(null)   // the server's add-up of today's meals
  const features = useFeatures()
  const goal = useMyTrainer(!!user)?.macroGoal || null
  const social = useSocial(user?.id)
  const load = () => api('/api/records?day=' + todayISO()).then(d => { setRecs(d.records); setToday(d.today) }).catch(() => setRecs([]))
  useEffect(() => { if (user) load(); else setRecs([]) }, [!!user])

  const del = r => confirmSheet({
    title: t('Delete this record?'), message: recordText(r.kind, r.v) + ' · ' + fmtDate(r.d, true),
    confirmText: t('Delete'), danger: true,
    onConfirm: () => deleteRecord(r.id).then(() => { toast(t('Record deleted')); load() }).catch(e => toast(e.message))
  })
  const fat = (recs || []).filter(r => r.kind === 'fat').slice().reverse()
  const zones = MEASURE_ZONES.map(([k, label]) => {
    const v = (recs || []).filter(r => r.kind === 'measures' && r.v[k] != null)
    return v.length ? { k, label, first: v[v.length - 1].v[k], last: v[0].v[k] } : null
  }).filter(Boolean)
  const lastW = S.bodyweight[S.bodyweight.length - 1]
  // today's meals, added up; shown with the trainer's daily goal when there is one
  const todayMeals = (recs || []).filter(r => r.kind === 'meal' && r.d === todayISO())
  const eaten = today ? Object.fromEntries(MACROS.map(([k]) => [k, today[k] || 0]))
    : Object.fromEntries(MACROS.map(([k]) => [k, todayMeals.reduce((n, r) => n + (r.v[k] || 0), 0)]))
  // body mass index, from the latest weigh-in and the latest height
  const heightCm = (recs || []).find(r => r.kind === 'measures' && r.v.height != null)?.v.height
  const bmi = lastW && heightCm ? lastW.w / ((heightCm / 100) ** 2) : null
  const showMacros = features.includes('macros') && (goal || todayMeals.some(r => MACROS.some(([k]) => r.v[k] != null)))

  return <div className="narrow">
    <div className="hdr"><div style={{ flex: 1 }}><h1 style={{ margin: 0 }}>{t('Log')}</h1>
      <div className="sub">{t('Your trainer sees what you log here')}</div></div></div>

    {/* one list, one row per thing to note down, like the Health app's categories */}
    <div className="sect">
      <div className="sect-b">
        {recordKindsFor(features).map(([k, def], i) => (
          <button key={k} className="lrow tap" disabled={!user && k !== 'weight'}
            onClick={() => recordSheet({ kind: k, onSaved: load })}>
            <span className="lrow-i" style={{ '--tint': TINTS[i % TINTS.length] }}><Icon name={def.icon} /></span>
            <div className="lrow-m"><span className="lrow-t">{t(def.label)}</span></div>
            {k === 'weight' && lastW && <span className="lrow-v">{fmtNum(lastW.w)} {S.unit}</span>}
            <Icon name="plus" className="lrow-k" />
          </button>
        ))}
      </div>
    </div>
    {features.includes('health') && <HealthSyncSoon />}
    {!user && <div className="empty small">{t('Create a profile to log body fat, measurements, steps, sleep and meals, and share them with a trainer.')}</div>}

    {showMacros && <div className="card">
      <h2 style={{ margin: '0 0 10px' }}>{t('Today’s macros')}</h2>
      {MACROS.map(([k, label, unit]) => {
        const target = goal?.[k], pct = target ? Math.min(100, Math.round(eaten[k] / target * 100)) : null
        return <div key={k} style={{ marginBottom: 10 }}>
          <div className="row between small"><span>{t(label)}</span>
            <span className="muted">{fmtNum(eaten[k])}{target ? ' / ' + fmtNum(target) : ''} {unit}</span></div>
          {target && <div role="progressbar" aria-label={t(label)} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
            style={{ height: 6, borderRadius: 3, background: 'var(--surface-3)', marginTop: 4, overflow: 'hidden' }}>
            <div style={{ width: pct + '%', height: '100%', background: 'var(--acc)' }} /></div>}
        </div>
      })}
      {!goal && <div className="dim small">{t('Your trainer has not set a daily goal yet.')}</div>}
    </div>}

    {bmi && <div className="card row between" style={{ gap: 8 }}>
      <div><h2 style={{ margin: 0 }}>{t('Body mass index')}</h2>
        <div className="dim small">{t('From your latest weight and height ({0} cm)', fmtNum(heightCm))}</div></div>
      <div style={{ fontSize: '1.6rem', fontWeight: 700 }}>{fmtNum(Math.round(bmi * 10) / 10)}</div>
    </div>}

    {fat.length > 1 && <div className="card">
      <h2 style={{ margin: '0 0 8px' }}>{t('Body fat')}</h2>
      <div className="chart"><LineChart points={fat.map(r => ({ t: new Date(r.d).getTime(), y: r.v.pct, d: r.d }))} h={130} unit="%" /></div>
    </div>}

    {zones.length > 0 && <div className="card">
      <h2 style={{ margin: '0 0 8px' }}>{t('Measurements (cm)')}</h2>
      <table className="dtable">
        <thead><tr><th>{t('Zone')}</th><th className="n">{t('Initial')}</th><th className="n">{t('Now')}</th></tr></thead>
        <tbody>{zones.map(z => <tr key={z.k}><td>{t(z.label)}</td><td className="n">{fmtNum(z.first)}</td><td className="n"><b>{fmtNum(z.last)}</b></td></tr>)}</tbody>
      </table>
    </div>}

    {user && <>
      <h4 className="sec">{t('Recently logged')}</h4>
      {!recs ? <div className="muted small">{t('Loading…')}</div>
        : recs.length ? <div className="card" style={{ padding: '4px 14px' }}>
          {recs.slice(0, 30).map((r, i) => <div key={r.id} className="row between" style={{ padding: '8px 0', borderTop: i ? '1px solid var(--sep)' : 'none', gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <div className="small" style={{ overflowWrap: 'anywhere' }}><b>{t(RECORD_KINDS[r.kind].label)}</b> · {recordText(r.kind, r.v)}</div>
              <div className="dim" style={{ fontSize: '.75rem' }}>{fmtDate(r.d, true)} · {r.role === 'trainer' ? t('by your trainer') : t('by you')}</div>
              <Reactions social={social} k={'r:' + r.id} myId={user.id} readOnly />
              {r.kind === 'meal' && <MealComments social={social} recordId={r.id} myId={user.id} />}
            </div>
            {r.role === 'client' && <button className="iconbtn" style={{ width: 44, height: 44, fontSize: 16, color: 'var(--red-ink)' }} onClick={() => del(r)} aria-label={t('Delete record')}><Icon name="trash" /></button>}
          </div>)}
        </div>
        : <div className="empty small">{t('Nothing logged yet. Tap one of the buttons above.')}</div>}

      <h4 className="sec">{t('Progress photos')}</h4>
      <ProgressPhotos owner={user.id} canUpload canDelete />
    </>}
  </div>
}
