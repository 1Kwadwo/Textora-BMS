// Scheduled sends ("Parents JHS 2, Friday 9am, every week") and automatic
// birthday / anniversary wishes. All times are Ghana time, which is GMT (UTC+0)
// all year, so the stored UTC times are also the local times.
const { db, ensureIndexes } = require('./store')
const { UserRepo } = require('../models')
const { getMongoStatus } = require('../db')
const contacts = require('./contacts')
const engine = require('./engine')
const { ContactError } = contacts

const uid = user => String(user._id || user.id)
const REPEATS = ['none', 'daily', 'weekly', 'monthly']
const MAX_ACTIVE_SCHEDULES = 100
const MAX_MESSAGE = 1600
const STALE_MS = 15 * 60 * 1000
const RECHECK_MS = 30 * 60 * 1000

// --------------------------------------------------------------------------
// Time helpers (UTC = Ghana time)
// --------------------------------------------------------------------------

// "2026-12-19T09:00" (from a datetime-local input, Ghana time) -> Date.
function parseGhanaDateTime(raw) {
  const s = String(raw || '').trim()
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]00:?00)?$/)
  if (!m) {
    const d = new Date(s)
    return /[zZ]|[+-]\d\d:?\d\d$/.test(s) && !isNaN(d) ? d : null
  }
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]))
  return isNaN(d) ? null : d
}

function daysInMonth(y, m) { return new Date(Date.UTC(y, m + 1, 0)).getUTCDate() }

// The run after `from`, keeping the time of day (and for monthly, the
// day of the month of `anchor`, or the month's last day when it is shorter).
function nextOccurrence(repeat, from, anchor) {
  const d = new Date(from)
  if (repeat === 'daily') d.setUTCDate(d.getUTCDate() + 1)
  else if (repeat === 'weekly') d.setUTCDate(d.getUTCDate() + 7)
  else if (repeat === 'monthly') {
    const day = new Date(anchor).getUTCDate()
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + 1
    const ny = y + Math.floor(m / 12), nm = m % 12
    d.setUTCFullYear(ny, nm, Math.min(day, daysInMonth(ny, nm)))
  } else return null
  return d
}

// Next run strictly after now (skips missed runs instead of sending them all at once).
function nextRunAfter(repeat, last, anchor, now) {
  let d = nextOccurrence(repeat, last, anchor)
  let guard = 0
  while (d && d <= now && guard++ < 1000) d = nextOccurrence(repeat, d, anchor)
  return d
}

const md = d => d.toISOString().slice(5, 10)
const isLeap = y => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)

// --------------------------------------------------------------------------
// Scheduled sends
// --------------------------------------------------------------------------

function cleanMessage(raw) {
  const message = String(raw || '').trim()
  if (!message) throw new ContactError(400, 'Type the message to send.')
  if (message.length > MAX_MESSAGE) throw new ContactError(400, `Keep the message under ${MAX_MESSAGE} characters.`)
  return message
}

async function scheduleView(s, groupNames) {
  return {
    id: s._id,
    message: s.message,
    senderId: s.senderId,
    groupIds: s.groupIds || [],
    groups: (s.groupIds || []).map(id => ({ id, name: groupNames.get(id) || null })),
    numbers: (s.numbers || []).length,
    sendAt: s.sendAt,
    nextRunAt: s.status === 'scheduled' ? s.nextRunAt : null,
    repeat: s.repeat,
    status: s.status,
    runCount: s.runCount || 0,
    estimate: s.estimate || null,
    lastRun: s.lastRun || null,
    createdAt: s.createdAt
  }
}

async function groupNameMap(userId) {
  return new Map((await db.groups.find({ userId })).map(g => [g._id, g.name]))
}

async function listSchedules(user) {
  const userId = uid(user)
  const rows = await db.schedules.find({ userId }, { sort: { createdAt: -1 }, limit: 200 })
  const names = await groupNameMap(userId)
  const active = rows.filter(s => s.status === 'scheduled' || s.status === 'sending').sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)))
  const done = rows.filter(s => !(s.status === 'scheduled' || s.status === 'sending'))
  return Promise.all([...active, ...done].map(s => scheduleView(s, names)))
}

async function createSchedule(user, body, now = new Date()) {
  const userId = uid(user)
  const message = cleanMessage(body && body.message)
  const repeat = REPEATS.includes(body && body.repeat) ? body.repeat : 'none'
  const sendAt = parseGhanaDateTime(body && body.sendAt)
  if (!sendAt) throw new ContactError(400, 'Pick the date and time to send.')
  if (sendAt.getTime() < now.getTime() - 60 * 1000) throw new ContactError(400, 'That time has already passed. Pick a time in the future.')
  if (sendAt.getTime() > now.getTime() + 366 * 86400000) throw new ContactError(400, 'Schedule up to one year ahead.')
  if (await db.schedules.count({ userId, status: 'scheduled' }) >= MAX_ACTIVE_SCHEDULES) throw new ContactError(400, `You can have up to ${MAX_ACTIVE_SCHEDULES} scheduled messages at once.`)

  const plan = await engine.planSend(user, { to: body.to, groupIds: body.groupIds, message, senderId: body.senderId })
  if (!plan.ok) throw new ContactError(plan.status, plan.data.message)

  const doc = await db.schedules.insert({
    userId,
    message,
    senderId: plan.senderId,
    groupIds: plan.groupIds,
    numbers: plan.extraNumbers,
    repeat,
    sendAt: sendAt.toISOString(),
    nextRunAt: sendAt.toISOString(),
    status: 'scheduled',
    runCount: 0,
    estimate: { recipients: plan.items.length, units: plan.needed },
    lastRun: null
  })
  return {
    schedule: await scheduleView(doc, await groupNameMap(userId)),
    balance: Number(user.balance || 0),
    short: Math.max(0, plan.needed - Number(user.balance || 0))
  }
}

async function cancelSchedule(user, id) {
  const doc = await db.schedules.updateOne({ _id: String(id), userId: uid(user), status: 'scheduled' }, { $set: { status: 'cancelled', cancelledAt: new Date().toISOString() } })
  if (!doc) throw new ContactError(404, 'That message is not waiting to send (it may have gone out already).')
  return { cancelled: true }
}

async function runSchedule(s, now) {
  const user = await UserRepo.findById(s.userId)
  let lastRun
  if (!user) lastRun = { at: now.toISOString(), ok: false, error: 'Account not found.' }
  else {
    const plan = await engine.planSend(user, { to: s.numbers, groupIds: s.groupIds, message: s.message, senderId: s.senderId })
    if (!plan.ok) lastRun = { at: now.toISOString(), ok: false, error: plan.data.message }
    else {
      let out
      try { out = await engine.executeSend(user, plan, { source: 'schedule' }) } catch (e) { out = { data: { ok: false, message: e.message } } }
      lastRun = out.data.ok
        ? { at: now.toISOString(), ok: true, recipients: out.data.sent_to.length, units: out.data.units_debited, failed: out.data.failed_count || 0 }
        : { at: now.toISOString(), ok: false, error: out.data.requiredCredits !== undefined
          ? `Not enough credits: needed ${out.data.requiredCredits}, balance was ${out.data.currentBalance}. Nothing was sent or charged.`
          : out.data.message }
    }
  }
  const next = s.repeat !== 'none' ? nextRunAfter(s.repeat, new Date(s.nextRunAt), new Date(s.sendAt), now) : null
  const $set = { lastRun, lockedAt: null }
  if (next) Object.assign($set, { status: 'scheduled', nextRunAt: next.toISOString() })
  else $set.status = lastRun.ok ? 'sent' : 'failed'
  await db.schedules.updateOne({ _id: s._id }, { $set, $inc: { runCount: 1 } })
  if (!lastRun.ok) console.warn(`[SMS schedule] ${s._id} for user ${s.userId} did not send: ${lastRun.error}`)
  return lastRun
}

async function runDueSchedules(now = new Date()) {
  const nowIso = now.toISOString()
  // A send that was cut off (server restart) is marked failed, never re-sent:
  // part of it may already have gone out.
  const stale = await db.schedules.find({ status: 'sending', lockedAt: { $lte: new Date(now - STALE_MS).toISOString() } })
  for (const s of stale) {
    await db.schedules.updateOne({ _id: s._id, status: 'sending' }, { $set: { status: s.repeat !== 'none' ? 'scheduled' : 'failed', nextRunAt: s.repeat !== 'none' ? nextRunAfter(s.repeat, new Date(s.nextRunAt), new Date(s.sendAt), now).toISOString() : s.nextRunAt, lockedAt: null, lastRun: { at: nowIso, ok: false, error: 'The send was interrupted. Check Message history before sending again.' } } })
  }
  const due = await db.schedules.find({ status: 'scheduled', nextRunAt: { $lte: nowIso } }, { sort: { nextRunAt: 1 }, limit: 20 })
  const ran = []
  for (const s of due) {
    const claimed = await db.schedules.updateOne({ _id: s._id, status: 'scheduled', nextRunAt: s.nextRunAt }, { $set: { status: 'sending', lockedAt: nowIso } })
    if (!claimed) continue
    ran.push({ id: s._id, ...(await runSchedule(claimed, now)) })
  }
  return ran
}

// --------------------------------------------------------------------------
// Birthday and anniversary wishes
// --------------------------------------------------------------------------

const KINDS = {
  birthday: { field: 'birthday', yearField: 'birthYear', message: 'Happy birthday, {firstname}! Wishing you good health, joy and a wonderful year ahead.' },
  anniversary: { field: 'anniversary', yearField: 'anniversaryYear', message: 'Happy anniversary, {name}! Wishing you many more happy years together.' }
}

function automationView(kind, a) {
  return {
    kind,
    enabled: !!(a && a.enabled),
    message: (a && a.message) || KINDS[kind].message,
    senderId: (a && a.senderId) || null,
    sendTime: (a && a.sendTime) || '08:00',
    groupIds: (a && a.groupIds) || [],
    lastRun: (a && a.lastRun) || null
  }
}

// Today's (or the given day's) people for one kind. 29 Feb birthdays are
// wished on 28 Feb in other years.
async function peopleFor(userId, kind, day, groupIds) {
  const field = KINDS[kind].field
  const mds = [md(day)]
  if (mds[0] === '02-28' && !isLeap(day.getUTCFullYear())) mds.push('02-29')
  let rows = await db.contacts.find({ userId, [field]: { $in: mds } }, { sort: { createdAt: 1 } })
  if (groupIds && groupIds.length) rows = rows.filter(c => groupIds.includes(c.groupId))
  const byPhone = new Map()
  for (const c of rows) if (!byPhone.has(c.phone)) byPhone.set(c.phone, c)
  return [...byPhone.values()]
}

async function getAutomations(user, now = new Date()) {
  const userId = uid(user)
  const rows = await db.automations.find({ userId })
  const out = {}
  for (const kind of Object.keys(KINDS)) out[kind] = automationView(kind, rows.find(r => r.kind === kind))

  // Who is coming up in the next 30 days.
  const all = await db.contacts.find({ userId })
  const names = await groupNameMap(userId)
  const upcoming = []
  const seen = new Set()
  for (let i = 0; i < 30; i++) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i))
    const mds = [md(day)]
    if (mds[0] === '02-28' && !isLeap(day.getUTCFullYear())) mds.push('02-29')
    for (const kind of Object.keys(KINDS)) {
      for (const c of all) {
        if (!mds.includes(c[KINDS[kind].field])) continue
        const key = kind + c.phone
        if (seen.has(key)) continue
        seen.add(key)
        const year = c[KINDS[kind].yearField]
        upcoming.push({ kind, date: day.toISOString().slice(0, 10), inDays: i, name: c.name || '', phone: c.phone, group: names.get(c.groupId) || '', years: year ? day.getUTCFullYear() - year : null })
      }
    }
  }
  const counts = {
    birthday: new Set(all.filter(c => c.birthday).map(c => c.phone)).size,
    anniversary: new Set(all.filter(c => c.anniversary).map(c => c.phone)).size
  }
  return { ...out, upcoming: upcoming.slice(0, 100), counts }
}

async function saveAutomation(user, kind, body, now = new Date()) {
  if (!KINDS[kind]) throw new ContactError(404, 'Unknown automation.')
  const userId = uid(user)
  const enabled = !!(body && body.enabled)
  const message = cleanMessage(body && body.message)
  const sendTime = String((body && body.sendTime) || '08:00')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendTime)) throw new ContactError(400, 'Pick a send time like 08:00.')
  const groupIds = Array.isArray(body && body.groupIds) ? [...new Set(body.groupIds.map(String))] : []
  for (const id of groupIds) await contacts.getGroup(user, id)
  const sender = engine.checkSender(user, body && body.senderId)
  if (!sender.ok) throw new ContactError(sender.status, sender.data.message)
  const $set = { enabled, message, sendTime, groupIds, senderId: sender.senderId, nextCheckAt: now.toISOString() }
  let doc = await db.automations.updateOne({ userId, kind }, { $set })
  if (!doc) {
    try { doc = await db.automations.insert({ userId, kind, lastRun: null, ...$set }) } catch (e) { doc = await db.automations.updateOne({ userId, kind }, { $set }) }
  }
  return automationView(kind, doc)
}

async function runAutomation(a, now) {
  const user = await UserRepo.findById(a.userId)
  if (!user) return { ok: false, error: 'Account not found.' }
  const year = now.getUTCFullYear()
  const today = now.toISOString().slice(0, 10)
  const people = await peopleFor(a.userId, a.kind, now, a.groupIds)
  const pending = []
  for (const p of people) {
    if (!(await db.occasionSends.findOne({ userId: a.userId, kind: a.kind, phone: p.phone, year }))) pending.push(p)
  }
  const prevSent = a.lastRun && a.lastRun.date === today ? Number(a.lastRun.sent || 0) : 0
  if (!pending.length) {
    const lastRun = { date: today, at: now.toISOString(), ok: true, sent: prevSent, due: people.length }
    await db.automations.updateOne({ _id: a._id }, { $set: { lastRun } })
    return lastRun
  }
  const plan = await engine.planSend(user, { people: pending.map(p => ({ phone: p.phone, name: p.name })), message: a.message, senderId: a.senderId })
  let lastRun
  if (!plan.ok) lastRun = { date: today, at: now.toISOString(), ok: false, sent: prevSent, due: people.length, error: plan.data.message }
  else {
    // Reserve each person for this year first, so a crash can never wish twice.
    for (const p of pending) {
      try { await db.occasionSends.insert({ userId: a.userId, kind: a.kind, phone: p.phone, year, date: today }) } catch (e) { /* already reserved */ }
    }
    let out
    try { out = await engine.executeSend(user, plan, { source: a.kind }) } catch (e) { out = { data: { ok: false, message: e.message } } }
    const sentSet = new Set(out.data.ok ? out.data.sent_to : [])
    // Free the people who were not sent (no credits, carrier failure) so a later check can try again today.
    for (const p of pending) if (!sentSet.has(p.phone)) await db.occasionSends.deleteOne({ userId: a.userId, kind: a.kind, phone: p.phone, year })
    lastRun = out.data.ok
      ? { date: today, at: now.toISOString(), ok: true, sent: prevSent + sentSet.size, due: people.length, units: out.data.units_debited }
      : { date: today, at: now.toISOString(), ok: false, sent: prevSent, due: people.length, error: out.data.requiredCredits !== undefined
        ? `Not enough credits for today's ${pending.length} ${a.kind === 'birthday' ? 'birthday' : 'anniversary'} message${pending.length === 1 ? '' : 's'} (needed ${out.data.requiredCredits}, balance ${out.data.currentBalance}). We will try again every 30 minutes today.`
        : out.data.message }
  }
  await db.automations.updateOne({ _id: a._id }, { $set: { lastRun } })
  if (!lastRun.ok) console.warn(`[SMS ${a.kind}] user ${a.userId}: ${lastRun.error}`)
  return lastRun
}

async function runDueAutomations(now = new Date()) {
  const nowIso = now.toISOString()
  const due = await db.automations.find({ enabled: true, nextCheckAt: { $lte: nowIso } }, { sort: { nextCheckAt: 1 }, limit: 50 })
  const ran = []
  for (const a of due) {
    const [hh, mm] = String(a.sendTime || '08:00').split(':').map(Number)
    const sendAtToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hh, mm))
    // Before today's send time: wait for it. After: check now, then every 30 minutes
    // until midnight (picks up contacts added today, and retries after a top-up).
    const next = now < sendAtToday ? sendAtToday : new Date(Math.min(now.getTime() + RECHECK_MS, Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, hh, mm)))
    const claimed = await db.automations.updateOne({ _id: a._id, nextCheckAt: a.nextCheckAt }, { $set: { nextCheckAt: next.toISOString() } })
    if (!claimed || now < sendAtToday) continue
    ran.push({ id: a._id, userId: a.userId, kind: a.kind, ...(await runAutomation(claimed, now)) })
  }
  return ran
}

// --------------------------------------------------------------------------
// Worker
// --------------------------------------------------------------------------

let timer = null
let busy = false
async function tick(now = new Date()) {
  if (busy) return
  busy = true
  try {
    await runDueSchedules(now)
    await runDueAutomations(now)
  } finally {
    busy = false
  }
}

function startWorker({ everyMs = 20000 } = {}) {
  if (timer) return
  let indexed = false
  timer = setInterval(() => {
    if (!indexed && getMongoStatus()) { indexed = true; ensureIndexes().catch(e => console.warn('[SMS worker] indexes', e.message)) }
    tick().catch(e => console.warn('[SMS worker]', e.message))
  }, everyMs)
  if (timer.unref) timer.unref()
}
function stopWorker() { if (timer) clearInterval(timer); timer = null }

module.exports = {
  REPEATS,
  parseGhanaDateTime,
  nextRunAfter,
  listSchedules,
  createSchedule,
  cancelSchedule,
  runDueSchedules,
  getAutomations,
  saveAutomation,
  runDueAutomations,
  tick,
  startWorker,
  stopWorker
}
