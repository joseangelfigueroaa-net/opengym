import { useState } from 'react'
import { LogoMark } from './Logo.jsx'

// A person's profile photo, or their initials on a tinted disc when there is none (or it fails).
// `v` is the photo's version from the server: it changes with every upload, so the browser can
// keep the image for good.
const initials = name => {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean)
  const first = w => [...w][0] || ''   // whole characters, so an emoji or accent isn't cut in half
  return ((first(words[0] || '') + (words.length > 1 ? first(words[words.length - 1]) : '')) || '?').toUpperCase()
}

export default function Avatar({ id, v, name, size = 40 }) {
  const [broken, setBroken] = useState(false)
  const style = { width: size, height: size, borderRadius: '50%', flex: 'none', objectFit: 'cover' }
  if (v && id && !broken) {
    return <img src={`/api/avatar?id=${encodeURIComponent(id)}&v=${encodeURIComponent(v)}`} alt="" style={style}
      loading="lazy" decoding="async" onError={() => setBroken(true)} />
  }
  return <span aria-hidden="true" style={{ ...style, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    background: 'var(--surface-2)', color: 'var(--label-2)', fontWeight: 600, fontSize: Math.round(size * 0.38), letterSpacing: 0 }}>
    {initials(name)}</span>
}

// A gym's logo, or the app's mark when the gym hasn't uploaded one.
export function GymLogo({ id, v, size = 34 }) {
  const [broken, setBroken] = useState(false)
  if (v && id && !broken) {
    return <img src={`/api/gym/logo?id=${encodeURIComponent(id)}&v=${encodeURIComponent(v)}`} alt=""
      style={{ width: size, height: size, borderRadius: 9, objectFit: 'contain', flex: 'none', background: 'var(--surface)' }}
      decoding="async" onError={() => setBroken(true)} />
  }
  return <LogoMark size={size} />
}
