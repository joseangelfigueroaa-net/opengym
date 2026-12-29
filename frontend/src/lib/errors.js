import { t } from './i18n.js'

// The API answers in short English phrases ({ error: 'no such client' }). They reach people as
// toasts and inline errors, so they go through the same string packs as the rest of the UI.
// Fixed phrases are plain keys; the few built from numbers or field names are matched here.
const FIELDS = { sets: 'sets', reps: 'reps', 'minimum reps': 'minimum reps', seconds: 'seconds', rounds: 'rounds', minutes: 'minutes',
  speed: 'speed', weight: 'weight', rest: 'rest', kg: 'weight', pct: 'body fat', n: 'steps', h: 'hours slept',
  waist: 'waist', hip: 'hips', chest: 'chest', arm: 'arm', thigh: 'thigh',
  kcal: 'calories', protein: 'protein', carbs: 'carbs', fat: 'fat',
  name: 'name', age: 'age',
  'the class size': 'the class size', 'the duration': 'the duration', 'the weekday': 'the weekday',
  openDays: 'the booking window', cancelHours: 'the cancellation window', maxActive: 'upcoming bookings per member', promoteHours: 'the waiting list cut-off', remindHours: 'the reminder', useCredits: 'class packs', 'the credits per class': 'the credits per class', 'the number of classes': 'the number of classes', story: 'story', description: 'description', certifications: 'certifications', methods: 'methods' }
const field = f => t(FIELDS[f] || f)

const PATTERNS = [
  [/^exercise (\d+): (.+)$/, (m, n, rest) => t('exercise {0}: {1}', n, translateError(rest))],
  [/^workout (\d+): (.+)$/, (m, n, rest) => t('workout {0}: {1}', n, translateError(rest))],
  [/^(\d{4}-\d\d-\d\d): (.+)$/, (m, d, rest) => d + ': ' + translateError(rest)],
  [/^verification failed: ?(.*)$/, (m, rest) => t('verification failed') + (rest ? ': ' + rest : '')],
  [/^(.+) must be a whole number from (\S+) to (\S+)$/, (m, f, lo, hi) => t('{0} must be a whole number from {1} to {2}', field(f), lo, hi)],
  [/^(.+) must be from (\S+) to (\S+)$/, (m, f, lo, hi) => t('{0} must be from {1} to {2}', field(f), lo, hi)],
  [/^(.+) must be between (\S+) and (\S+)$/, (m, f, lo, hi) => t('{0} must be from {1} to {2}', field(f), lo, hi)],
  [/^workouts can be assigned up to (\d+) days ahead$/, (m, n) => t('workouts can be assigned up to {0} days ahead', n)],
  [/^up to (\d+) exercises per workout$/, (m, n) => t('up to {0} exercises per workout', n)],
  [/^up to (\d+) workouts at once$/, (m, n) => t('up to {0} workouts at once', n)],
  [/^messages are limited to (\d+) characters$/, (m, n) => t('messages are limited to {0} characters', n)],
  [/^(.+) is limited to (\d+) characters$/, (m, f, n) => t('{0} is limited to {1} characters', field(f), n)],
  [/^bookings open (\d+) days before the class$/, (m, n) => t('bookings open {0} days before the class', n)],
  [/^you can hold up to (\d+) upcoming classes at a time$/, (m, n) => t('you can hold up to {0} upcoming classes at a time', n)],
  [/^a gym can have up to (\d+) classes$/, (m, n) => t('a gym can have up to {0} classes', n)],
  [/^the timetable holds up to (\d+) classes a week$/, (m, n) => t('the timetable holds up to {0} classes a week', n)],
  [/^the spot must be a number from 1 to (\d+)$/, (m, n) => t('the spot must be a number from 1 to {0}', n)],
  [/^this class costs (\d+) credits and you do not have enough$/, (m, n) => t('this class costs {0} credits and you do not have enough', n)],
  [/^you can book up to (\d+) classes every week$/, (m, n) => t('you can book up to {0} classes every week', n)],
  [/^up to (\d+) (certifications|methods)$/, (m, n, f) => t('up to {0} {1}', n, field(f))],
]

export function translateError(msg) {
  if (!msg) return msg
  for (const [re, fn] of PATTERNS) { const m = msg.match(re); if (m) return fn(...m) }
  return t(msg)
}
