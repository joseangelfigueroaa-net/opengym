import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { webauthnOK, passkeyLogin, passkeyRegister, api, BIO } from '../lib/api.js'
import { hasData } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { DEMO, REPO } from '../lib/demo.js'
import { useState, useRef, useEffect } from 'react'
import { pendingInviteToken } from '../lib/trainer.js'
import Icon from '../components/Icon.jsx'
import { LogoMark, BRAND } from '../components/Logo.jsx'
import { Button } from '../components/ui.jsx'

function RegisterSheet({ close }) {
  const { setUser, pushState, pullState } = useStore()
  const [name, setName] = useState('')
  const [code, setCode] = useState(() => (pendingInviteToken() || '').toUpperCase())
  const [inviteOnly, setInviteOnly] = useState(false)
  const ref = useRef(null)
  useEffect(() => { setTimeout(() => ref.current?.focus(), 250) }, [])
  useEffect(() => { api('/api/config').then(c => setInviteOnly(!!c.invite_only)).catch(() => {}) }, [])
  const go = async () => {
    const n = name.trim()
    if (!n) { useUI.getState().toast(t('Enter a name')); return }
    if (inviteOnly && !code.trim()) { useUI.getState().toast(t('An invite code is required')); return }
    try {
      const u = await passkeyRegister(n, code.trim())
      setUser(u, { adopt: true }); close()
      if (hasData(useStore.getState().S)) { await pushState(); useUI.getState().toast(t('Profile created — data from this device moved into it')) }
      else { await pullState(); useUI.getState().toast(t('Welcome, {0}', u.name)) }
    } catch (e) { if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') useUI.getState().toast(e.message || t('Registration failed')) }
  }
  return <>
    <h3>{t('Create your profile')}</h3>
    <div className="muted small" style={{ marginBottom: 14 }}>{t('Pick a name, then confirm with {0}. The passkey is saved in your device — no password needed.', BIO)}</div>
    <input ref={ref} className="input" placeholder={t('Your name')} maxLength={40} autoCapitalize="words" autoComplete="name" enterKeyHint="next" value={name} onChange={e => setName(e.target.value)} />
    {inviteOnly && <>
      <div style={{ height: 10 }} />
      <input className="input" placeholder={t('Invite code')} maxLength={40} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" value={code}
        onChange={e => setCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center' }} />
      <div className="dim small" style={{ marginTop: 6 }}>{t('This app is invite-only — enter the code you were given.')}</div>
    </>}
    <div style={{ height: 12 }} />
    <Button variant="primary" onClick={go}>{t('Create passkey')}</Button>
  </>
}

// What the server says when a Google sign-in comes back without a session (see api/server.js).
const GOOGLE_MSG = {
  cancelled: 'Google sign-in was cancelled.',
  expired: 'The Google sign-in expired. Try again.',
  failed: 'Google sign-in failed. Try again.',
  invite: 'An invite code is required to create a profile here.',
  disabled: 'This profile is disabled. Ask the administrator.',
  off: 'Google sign-in is not set up on this instance.'
}

export default function Login() {
  const { setUser, pullState, setGuest } = useStore()
  // Opened from a trainer's invite link: say whose, so the person knows why they're signing up.
  const [inviter, setInviter] = useState(null)
  const [gymName, setGymName] = useState(null)   // or a gym's link
  const [google, setGoogle] = useState(false)
  const [inviteOnly, setInviteOnly] = useState(false)
  const [code, setCode] = useState(() => (pendingInviteToken() || '').toUpperCase())
  useEffect(() => {
    const token = pendingInviteToken()
    if (token) api('/api/invite?token=' + encodeURIComponent(token)).then(r => setInviter(r.trainer.name))
      .catch(() => api('/api/gym/join?token=' + encodeURIComponent(token)).then(r => setGymName(r.gym.name)).catch(() => {}))
    api('/api/config').then(c => { setGoogle(!!c.google); setInviteOnly(!!c.invite_only) }).catch(() => {})
    // coming back from Google: the server puts the outcome in the address after #/login?google=
    const why = (window.location.hash.split('google=')[1] || '').split('&')[0]
    if (why && GOOGLE_MSG[why]) useUI.getState().toast(t(GOOGLE_MSG[why]))
  }, [])
  const googleSignIn = () => {
    const q = inviteOnly && code.trim() ? '?code=' + encodeURIComponent(code.trim()) : ''
    window.location.href = '/api/auth/google/start' + q
  }
  const signIn = async () => {
    try { const u = await passkeyLogin(); setUser(u); await pullState(); useUI.getState().toast(t('Welcome back, {0}', u.name)) }
    catch (e) { if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') useUI.getState().toast(e.message || t('Sign-in failed')) }
  }
  // The logo goes back to the landing page (the public front at "/").
  const head = <>
    <a href="#/" aria-label={`${BRAND}: volver a la página principal`} style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'center', color: 'inherit', textDecoration: 'none' }}>
      <LogoMark size={64} />
      <h1 className="brand-word" translate="no" style={{ fontSize: 36, margin: '14px 0 4px' }}>{BRAND}</h1>
    </a>
  </>
  const wrap = { display: 'flex', flexDirection: 'column', justifyContent: 'center', minHeight: '78vh', textAlign: 'center' }

  // Demo build: no backend to sign in against — the only way in is the local guest profile.
  if (DEMO) return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 30 }}>{t('Live demo — everything stays in this browser.')}</div>
      <Button variant="primary" icon="sparkles" onClick={() => setGuest(true)}>{t('Start the demo')}</Button>
      <div className="card small muted" style={{ textAlign: 'left', marginTop: 16 }}>
        {t('This demo runs entirely in your browser on example data — nothing is sent anywhere. Passkey sign-in and sync across your devices come with the Trainnery server, which you get by self-hosting it.')}
      </div>
      <div className="dim small" style={{ marginTop: 22, lineHeight: 1.6 }}>
        <a href={REPO} target="_blank" rel="noopener">{t('Self-host it in a minute →')}</a>
      </div>
    </div>
  )

  return (
    <div className="narrow" style={wrap}>
      {head}
      <div className="muted" style={{ marginBottom: 34 }}>{t('Your workouts. Your weights. Your profile.')}</div>
      {inviter && <div className="card small" style={{ textAlign: 'left', marginBottom: 16, borderColor: 'var(--acc)' }}>
        {t('{0} invited you to be their client. Create your profile, or sign in if you already have one, to accept.', inviter)}
      </div>}
      {gymName && <div className="card small" style={{ textAlign: 'left', marginBottom: 16, borderColor: 'var(--acc)' }}>
        {t('You were invited to {0}. Create your profile, or sign in if you already have one, to join.', gymName)}
      </div>}
      {google && <>
        {inviteOnly && <input className="input" placeholder={t('Invite code')} maxLength={40} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off" value={code} aria-label={t('Invite code')}
          onChange={e => setCode(e.target.value.toUpperCase())} style={{ letterSpacing: '.14em', fontWeight: 600, textAlign: 'center', marginBottom: 10 }} />}
        <Button icon="person" onClick={googleSignIn}>{t('Continue with Google')}</Button>
        <div className="dim small" style={{ margin: '6px 0 14px' }}>{t('Google and Gmail accounts work too.')}</div>
      </>}
      {webauthnOK() ? <>
        <Button variant="primary" icon="person" onClick={signIn}>{t('Sign in with passkey')}</Button>
        <div style={{ height: 10 }} />
        <Button icon="sparkles" onClick={() => useUI.getState().openSheet(close => <RegisterSheet close={close} />)}>{t('Create new profile')}</Button>
        <div style={{ height: 10 }} />
      </> : <div className="card small muted" style={{ textAlign: 'left' }}>{t("This browser doesn't support passkeys. Open Trainnery in an up-to-date Safari or Chrome to sign in.")}</div>}
      <div className="dim small" style={{ marginTop: 26, lineHeight: 1.5 }}>{t('Passkeys use {0} — no passwords.', BIO)}<br />{t('Each profile keeps its own plan, workouts & body weight.')}</div>
    </div>
  )
}
