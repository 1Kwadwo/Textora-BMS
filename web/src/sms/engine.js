// Plans and sends SMS for the dashboard, scheduled sends and birthday /
// anniversary wishes. One place for: who gets it, what each person's text is,
// what it costs (units x 1.0 in Ghana, 1.6 abroad, 1 unit = GH₵ 0.05), the
// wallet debit, the carrier call, refunds and the history log.
const { UserRepo, SmsLogRepo } = require('../models')
const { isGhanaNumber, normalizeNumber, calculateSMSUnits, sendSMS } = require('../services/sms')
const { allowedSenderIdsFor } = require('../services/senderIdRequests')
const contacts = require('./contacts')

const NAME_TOKEN = /\{\s*(name|first_?name)\s*\}/gi
const hasTokens = msg => /\{\s*(name|first_?name)\s*\}/i.test(String(msg || ''))

// Fills {name} and {firstname}. A contact with no name gets the text without
// the gap, e.g. "Happy birthday {name}!" -> "Happy birthday!".
function personalize(message, name) {
  const full = String(name || '').trim()
  const first = full.split(/\s+/)[0] || ''
  return String(message)
    .replace(NAME_TOKEN, (_, k) => (k.toLowerCase() === 'name' ? full : first))
    .replace(/[ \t]+([,.!?;:])/g, '$1')
    .replace(/[,;:]+([.!?])/g, '$1')
    .replace(/^[,;:][ \t]*/gm, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
}

const unitsFor = (text, phone) => calculateSMSUnits(text) * (isGhanaNumber(phone) ? 1.0 : 1.6)
const round2 = n => Number(Number(n).toFixed(2))

function parseNumbers(to) {
  if (Array.isArray(to)) return to.map(normalizeNumber).filter(Boolean)
  if (typeof to === 'string') return to.split(/[\n,;]+/).map(normalizeNumber).filter(Boolean)
  return []
}

function checkSender(user, senderId) {
  const allowedList = allowedSenderIdsFor(user)
  if (allowedList.length === 0) {
    return { ok: false, status: 403, data: { ok: false, noSenderId: true, message: 'You don\'t have an approved sender ID yet. Register one under Sender IDs first.' } }
  }
  const sId = senderId ? String(senderId).trim() : allowedList[0]
  if (!allowedList.includes(sId.toUpperCase())) {
    return { ok: false, status: 403, data: { ok: false, message: `Sender ID "${sId}" is not approved for your account. Register it under Sender IDs first.` } }
  }
  return { ok: true, senderId: sId }
}

// Works out who gets what and what it costs, without sending.
// body: { to, groupIds, message, senderId } or, for wishes, { people: [{ phone, name }] }.
async function planSend(user, body) {
  const { to, groupIds, message, senderId, people } = body || {}
  const hasGroups = Array.isArray(groupIds) && groupIds.length > 0
  if ((!to && !hasGroups && !people) || !message) {
    return { ok: false, status: 400, data: { ok: false, message: 'Recipients ("to") and "message" are required.' } }
  }
  const userId = String(user._id || user.id)
  const byPhone = new Map()
  let groups = []
  if (people) for (const p of people) if (p.phone && !byPhone.has(p.phone)) byPhone.set(p.phone, { phone: p.phone, name: p.name || '' })
  if (hasGroups) {
    const res = await contacts.membersOf(userId, groupIds)
    if (res.missing.length) return { ok: false, status: 404, data: { ok: false, message: 'One of the chosen groups no longer exists. Pick your groups again.' } }
    groups = res.groups
    for (const m of res.members) if (!byPhone.has(m.phone)) byPhone.set(m.phone, m)
  }
  const extraNumbers = parseNumbers(to)
  for (const n of extraNumbers) if (!byPhone.has(n)) byPhone.set(n, { phone: n, name: '' })
  const people_ = [...byPhone.values()]
  if (people_.length === 0) {
    return { ok: false, status: 400, data: { ok: false, message: hasGroups ? 'The chosen groups have no contacts yet.' : 'No valid recipient phone numbers provided.' } }
  }
  const sender = checkSender(user, senderId)
  if (!sender.ok) return sender

  const text = String(message)
  const personal = hasTokens(text)
  const items = people_.map(p => {
    const t = personal ? personalize(text, p.name) : text
    return { phone: p.phone, name: p.name, text: t, units: unitsFor(t, p.phone) }
  })
  const needed = round2(items.reduce((s, i) => s + i.units, 0))
  return {
    ok: true,
    recipients: items.map(i => i.phone),
    items,
    message: text,
    personalized: personal,
    senderId: sender.senderId,
    groupIds: groups.map(g => g.id),
    groups,
    extraNumbers,
    needed
  }
}

// Runs fn over list with at most `limit` running at once.
async function pool(list, limit, fn) {
  const out = new Array(list.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) { const i = next++; out[i] = await fn(list[i], i) }
  })
  await Promise.all(workers)
  return out
}

// Debits the wallet and sends a plan. People who get the same text go in one
// carrier call; personalised texts go one call per text. A failed call is
// refunded. Returns { status, data } in the dashboard's response shape.
async function executeSend(user, plan, { source } = {}) {
  const userId = user._id || user.id
  const { senderId: sId, needed: totalCreditsNeeded } = plan
  const debitRes = await UserRepo.debitBalance(userId, totalCreditsNeeded)
  if (!debitRes.ok) {
    return { status: 400, data: {
      ok: false,
      message: `Insufficient balance. Required: ${totalCreditsNeeded} credits, Available: ${debitRes.balance} credits. Please recharge your wallet.`,
      requiredCredits: totalCreditsNeeded,
      currentBalance: debitRes.balance
    } }
  }

  const batches = new Map()
  for (const it of plan.items) {
    const b = batches.get(it.text) || { text: it.text, phones: [], units: 0 }
    b.phones.push(it.phone)
    b.units += it.units
    batches.set(it.text, b)
  }
  const list = [...batches.values()]
  const results = await pool(list, 5, async b => {
    try {
      return { ok: true, b, res: await sendSMS({ to: b.phones, message: b.text, senderId: sId }) }
    } catch (err) {
      return { ok: false, b, error: err.message }
    }
  })
  const failed = results.filter(r => !r.ok)
  const sent = results.filter(r => r.ok)
  const refund = round2(failed.reduce((s, r) => s + r.b.units, 0))
  let remaining = debitRes.balance
  if (refund > 0) {
    await UserRepo.creditBalance(userId, refund)
    remaining = round2(remaining + refund)
  }
  if (!sent.length) {
    return { status: 500, data: { ok: false, message: 'Carrier sending failed: ' + failed[0].error } }
  }
  const sentPhones = sent.flatMap(r => r.b.phones)
  const units = round2(totalCreditsNeeded - refund)
  const logEntry = await SmsLogRepo.create({
    userId,
    recipients: sentPhones,
    message: plan.message,
    senderId: sId,
    unitsDebited: units,
    remainingBalance: remaining,
    status: failed.length ? 'partial' : 'success',
    source
  })
  return { status: 200, data: {
    ok: true,
    message: failed.length
      ? `SMS dispatched to ${sentPhones.length} of ${plan.items.length} recipients. ${failed.reduce((s, r) => s + r.b.phones.length, 0)} failed and were refunded.`
      : `SMS dispatched to ${sentPhones.length} recipients successfully.`,
    units_debited: units,
    remaining_balance: remaining,
    data: sent.length === 1 ? sent[0].res : { batches: sent.length },
    sent_to: sentPhones,
    failed_count: failed.reduce((s, r) => s + r.b.phones.length, 0),
    log: logEntry
  } }
}

module.exports = { planSend, executeSend, personalize, hasTokens, checkSender, parseNumbers }
