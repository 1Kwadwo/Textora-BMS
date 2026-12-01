// Guards the sign-up verification SMS so one sign-up costs one SMS.
//
// Every OTP SMS is paid for from the platform's own Arkesel credits, so a
// double-click, a retried request or a user who keeps pressing "Sign in" must
// not turn into several paid messages. Three rules:
//   1. Reuse a still-valid code instead of making a new one, so any repeat
//      message carries the same code (the user's first SMS stays usable).
//   2. One verification SMS per phone number per minute, and at most
//      SMS_PER_HOUR per number per hour.
//   3. Only one sign-up request per email is handled at a time.
// State is kept in memory: the website runs as one process (PM2 kebsend-web).

const SMS_COOLDOWN_MS = 60 * 1000
const SMS_PER_HOUR = 4
const HOUR_MS = 60 * 60 * 1000
const CODE_TTL_MS = 15 * 60 * 1000
// A code with less than this left is replaced instead of reused.
const MIN_REMAINING_MS = 2 * 60 * 1000

const smsHistory = new Map() // phone -> [timestamps]
const inFlight = new Set() // lowercased emails with a sign-up being handled

function newCode() {
  return Math.floor(100000 + Math.random() * 900000).toString()
}

// Returns { code, expiry, reused } for a user, keeping the current code when it
// still has time left.
function codeFor(user, now = Date.now()) {
  const exp = user && user.verificationCodeExpiry ? new Date(user.verificationCodeExpiry).getTime() : 0
  if (user && user.verificationCode && exp - now > MIN_REMAINING_MS) {
    return { code: String(user.verificationCode), expiry: new Date(exp), reused: true }
  }
  return { code: newCode(), expiry: new Date(now + CODE_TTL_MS), reused: false }
}

function phoneKey(phone) {
  return String(phone || '').replace(/\D/g, '')
}

// Checks and, when allowed, records a verification SMS to this phone.
// Returns { ok: true } or { ok: false, reason, retryAfter }.
function takeSmsSlot(phone, now = Date.now()) {
  const key = phoneKey(phone)
  if (!key) return { ok: false, reason: 'no_phone' }
  const recent = (smsHistory.get(key) || []).filter(t => now - t < HOUR_MS)
  const last = recent[recent.length - 1]
  if (last && now - last < SMS_COOLDOWN_MS) {
    smsHistory.set(key, recent)
    return { ok: false, reason: 'cooldown', retryAfter: Math.ceil((SMS_COOLDOWN_MS - (now - last)) / 1000) }
  }
  if (recent.length >= SMS_PER_HOUR) {
    smsHistory.set(key, recent)
    return { ok: false, reason: 'hourly_limit', retryAfter: Math.ceil((HOUR_MS - (now - recent[0])) / 1000) }
  }
  recent.push(now)
  smsHistory.set(key, recent)
  return { ok: true }
}

// Seconds until this phone may get another verification SMS (0 = now).
function smsWaitSeconds(phone, now = Date.now()) {
  const recent = (smsHistory.get(phoneKey(phone)) || []).filter(t => now - t < HOUR_MS)
  if (!recent.length) return 0
  const last = recent[recent.length - 1]
  let wait = 0
  if (now - last < SMS_COOLDOWN_MS) wait = SMS_COOLDOWN_MS - (now - last)
  if (recent.length >= SMS_PER_HOUR) wait = Math.max(wait, HOUR_MS - (now - recent[0]))
  return Math.ceil(wait / 1000)
}

// Marks a sign-up for this email as in progress. Returns false when one is
// already running (a double-click or a retried request).
function beginSignup(email) {
  const key = String(email || '').toLowerCase().trim()
  if (!key) return true
  if (inFlight.has(key)) return false
  inFlight.add(key)
  return true
}

function endSignup(email) {
  inFlight.delete(String(email || '').toLowerCase().trim())
}

const _sweep = setInterval(() => {
  const now = Date.now()
  for (const [k, list] of smsHistory) {
    if (!list.length || now - list[list.length - 1] >= HOUR_MS) smsHistory.delete(k)
  }
}, 10 * 60 * 1000)
if (_sweep.unref) _sweep.unref()

function _reset() {
  smsHistory.clear()
  inFlight.clear()
}

module.exports = {
  SMS_COOLDOWN_MS,
  SMS_PER_HOUR,
  codeFor,
  takeSmsSlot,
  smsWaitSeconds,
  beginSignup,
  endSignup,
  _reset
}
