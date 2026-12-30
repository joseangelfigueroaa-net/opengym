import { t } from '../lib/i18n.js'
import Icon from './Icon.jsx'

// Apple Health / Health Connect and smart scale sync (Trainnery, Silver plan and up), announced
// before it ships: both need the native apps, since neither the platforms nor the scales hand
// that data to a web page. Until then the client logs steps, sleep, weight and body fat by hand,
// which is what this card points to.
// A footnote under the Log list rather than a card: it announces something the client cannot use yet.
export default function HealthSyncSoon() {
  return <p className="sect-f row" style={{ gap: 6, alignItems: 'flex-start', margin: '-14px 0 22px' }}>
    <Icon name="heart" style={{ color: 'var(--red)', flex: 'none', marginTop: 2 }} aria-hidden="true" />
    <span><b style={{ fontWeight: 600 }}>{t('Coming soon')}:</b> {t('Soon your steps, sleep, weight and body fat will arrive on their own from Apple Health, Google Health Connect and smart scales. Meanwhile, log them here.')}</span>
  </p>
}
