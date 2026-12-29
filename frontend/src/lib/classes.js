// Group classes (Trainnery): the vocabulary the class screens share. Every rule — seats, the
// waiting list, the booking window, late cancels — lives on the server (api/trainer/classes.js).
import { api } from './api.js'
import { t, dateLocale } from './i18n.js'

export const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body || {}) })

// Monday first, the way a gym's week is printed on the wall. Values are JS weekdays (0 = Sunday).
export const WEEKDAYS = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday']]
export const weekdayName = n => t((WEEKDAYS.find(w => w[0] === n) || WEEKDAYS[0])[1])

export const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10)
const utcDate = iso => new Date(iso + 'T12:00:00Z')
/** "Tuesday 17 November", in the app's language. */
export const dayLong = iso => utcDate(iso).toLocaleDateString(dateLocale(), { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
/** "Tue 17" for the day strip. */
export const dayShort = iso => ({
  wd: utcDate(iso).toLocaleDateString(dateLocale(), { timeZone: 'UTC', weekday: 'short' }).replace('.', ''),
  n: utcDate(iso).getUTCDate()
})
export const dayLabel = (iso, today) => iso === today ? t('Today') : iso === addDays(today, 1) ? t('Tomorrow') : dayLong(iso)

/** How full a class is, in words a member reads at a glance. */
export function seatsText(s) {
  const free = Math.max(0, s.cap - s.taken)
  if (s.cancelled) return t('Cancelled')
  if (free === 0) return s.waiting ? (s.waiting === 1 ? t('Full · 1 waiting') : t('Full · {0} waiting', s.waiting)) : t('Full')
  return free === 1 ? t('1 seat left of {0}', s.cap) : t('{0} seats left of {1}', free, s.cap)
}
export const isFull = s => s.taken >= s.cap

/** What the server said, as a toast once a booking went through. */
export const bookedText = r => r.state === 'booked' ? (r.spot ? t('Seat booked · spot {0}', r.spot) : t('Seat booked')) : t('You are number {0} on the waiting list', r.position)

export const creditsText = n => n === 1 ? t('1 credit') : t('{0} credits', n)
/** A pack in one line: "10 classes · 4 left · until 30 Dec". */
export const packText = k => [...(k.unlimited ? [t('Unlimited')] : [k.n === 1 ? t('1 class') : t('{0} classes', k.n), k.left === 1 ? t('1 left') : t('{0} left', k.left)]),
  k.expires ? (k.expired ? t('expired {0}', shortDate(k.expires)) : t('until {0}', shortDate(k.expires))) : null].filter(Boolean).join(' · ')
/** A balance: "Unlimited until 31 Jan" or "4 credits". */
export const balanceText = c => c.unlimited ? (c.unlimitedUntil ? t('Unlimited until {0}', shortDate(c.unlimitedUntil)) : t('Unlimited')) : creditsText(c.left)
export const shortDate = iso => utcDate(iso).toLocaleDateString(dateLocale(), { timeZone: 'UTC', day: 'numeric', month: 'short' })
