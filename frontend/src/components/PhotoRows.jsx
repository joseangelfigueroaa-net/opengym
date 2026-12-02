import { useRef, useState } from 'react'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { api } from '../lib/api.js'
import { t } from '../lib/i18n.js'
import { squarePhoto, fittedLogo } from '../lib/image.js'
import Avatar, { GymLogo } from './Avatar.jsx'

// Settings rows to set or remove your profile photo and, for a gym owner, the gym's logo.
// The picture is cropped and re-encoded on the phone (lib/image.js) before it is sent.
function PickRow({ preview, title, subtitle, onPick, busy }) {
  const input = useRef(null)
  return <>
    <button type="button" className="lrow tap" onClick={() => input.current?.click()} disabled={busy}>
      <span style={{ marginRight: 12, display: 'inline-flex' }}>{preview}</span>
      <span className="lrow-m"><span className="lrow-t">{title}</span>{subtitle && <span className="lrow-s">{subtitle}</span>}</span>
    </button>
    <input ref={input} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onPick(f) }} />
  </>
}

const errorText = e => e.message === 'not_image' ? t('Choose an image file.') : e.message === 'too_big' ? t('That image is too large.') : e.message

export function ProfilePhotoRow() {
  const user = useStore(s => s.user)
  const setUser = useStore(s => s.setUser)
  const toast = useUI(s => s.toast)
  const [busy, setBusy] = useState(false)
  if (!user) return null
  const save = async f => {
    setBusy(true)
    try {
      const file = await squarePhoto(f)
      const r = await api('/api/me/avatar', { method: 'POST', body: JSON.stringify({ file }) })
      setUser({ ...useStore.getState().user, avatar: r.avatar }); toast(t('Profile photo updated'))
    } catch (e) { toast(errorText(e)) } finally { setBusy(false) }
  }
  const remove = async () => {
    setBusy(true)
    try { await api('/api/me/avatar/delete', { method: 'POST', body: '{}' }); setUser({ ...useStore.getState().user, avatar: null }); toast(t('Profile photo removed')) }
    catch (e) { toast(e.message) } finally { setBusy(false) }
  }
  return <>
    <PickRow busy={busy} onPick={save} preview={<Avatar id={user.id} v={user.avatar} name={user.name} size={36} />}
      title={busy ? t('Saving…') : user.avatar ? t('Change profile photo') : t('Add a profile photo')}
      subtitle={user.trainer ? t('Your clients see it next to your name.') : t('Your trainer and your gym see it next to your name.')} />
    {user.avatar && <button type="button" className="lrow tap danger" onClick={remove} disabled={busy}><span className="lrow-m"><span className="lrow-t">{t('Remove profile photo')}</span></span></button>}
  </>
}

export function GymLogoRow() {
  const user = useStore(s => s.user)
  const setUser = useStore(s => s.setUser)
  const toast = useUI(s => s.toast)
  const [busy, setBusy] = useState(false)
  if (user?.gym?.role !== 'owner') return null
  const g = user.gym
  const setLogo = logo => { const u = useStore.getState().user; setUser({ ...u, gym: { ...u.gym, logo } }) }
  const save = async f => {
    setBusy(true)
    try {
      const file = await fittedLogo(f)
      const r = await api('/api/gym/logo', { method: 'POST', body: JSON.stringify({ file }) })
      setLogo(r.logo); toast(t('Gym logo updated'))
    } catch (e) { toast(errorText(e)) } finally { setBusy(false) }
  }
  const remove = async () => {
    setBusy(true)
    try { await api('/api/gym/logo/delete', { method: 'POST', body: '{}' }); setLogo(null); toast(t('Gym logo removed')) }
    catch (e) { toast(e.message) } finally { setBusy(false) }
  }
  return <>
    <PickRow busy={busy} onPick={save} preview={<GymLogo id={g.id} v={g.logo} size={36} />}
      title={busy ? t('Saving…') : g.logo ? t('Change the gym logo') : t('Add the gym logo')}
      subtitle={t('Your trainers and members see it in the app.')} />
    {g.logo && <button type="button" className="lrow tap danger" onClick={remove} disabled={busy}><span className="lrow-m"><span className="lrow-t">{t('Remove the gym logo')}</span></span></button>}
  </>
}
