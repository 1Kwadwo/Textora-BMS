// Contact groups ("Parents JHS 2", "Church members"): saved once, reused for
// sends, schedules and birthday/anniversary wishes.
const { db } = require('./store')
const { toCanonicalGhanaPhone } = require('../services/sms')

const MAX_GROUPS = 200
const MAX_GROUP_CONTACTS = 50000
const MAX_IMPORT_ROWS = 20000

const uid = user => String(user._id || user.id)

class ContactError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

// --------------------------------------------------------------------------
// Parsing
// --------------------------------------------------------------------------

// Ghana mobile numbers become 233XXXXXXXXX. Other international numbers are
// kept as digits when written with + or 00 (they cost 1.6 units per part).
function normalizeContactPhone(raw) {
  const s = String(raw == null ? '' : raw).trim()
  if (!s) return null
  const gh = toCanonicalGhanaPhone(s)
  if (gh) return gh
  let digits = s.replace(/\D/g, '')
  if (/^\s*(\+|00)/.test(s)) digits = digits.replace(/^00/, '')
  else return null
  if (digits.length >= 10 && digits.length <= 15 && !digits.startsWith('0')) return digits
  return null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const pad = n => String(n).padStart(2, '0')

function monthFromWord(w) {
  const i = MONTHS.indexOf(String(w).slice(0, 3).toLowerCase())
  return i < 0 ? null : i + 1
}
function fullYear(y) {
  if (y == null || y === '') return null
  let n = Number(y)
  if (!Number.isInteger(n)) return null
  if (String(y).length <= 2) {
    const nowYY = new Date().getUTCFullYear() % 100
    n += n > nowYY ? 1900 : 2000
  }
  return n >= 1900 && n <= new Date().getUTCFullYear() + 1 ? n : NaN
}

// Reads a birthday or anniversary. Day comes before month (Ghana style:
// 25/12/1990). Returns { md: 'MM-DD', year } , null for an empty cell, or
// false when the text is not a date.
function parseDay(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/,/g, ' ').replace(/\s+/g, ' ')
  if (!s) return null
  let d, m, y = null, mt
  if ((mt = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/))) { y = mt[1]; m = mt[2]; d = mt[3] }
  else if ((mt = s.match(/^(\d{1,2})[-/.](\d{1,2})(?:[-/.](\d{2}|\d{4}))?$/))) { d = mt[1]; m = mt[2]; y = mt[3] }
  else if ((mt = s.match(/^(\d{1,2})[ -]([a-z]{3,9})\.?(?:[ -](\d{2}|\d{4}))?$/i))) { d = mt[1]; m = monthFromWord(mt[2]); y = mt[3] }
  else if ((mt = s.match(/^([a-z]{3,9})\.? (\d{1,2})(?: (\d{4}))?$/i))) { m = monthFromWord(mt[1]); d = mt[2]; y = mt[3] }
  else return false
  d = Number(d); m = Number(m)
  if (!m || m < 1 || m > 12 || !d || d < 1 || d > DAYS_IN[m - 1]) return false
  const year = fullYear(y)
  if (Number.isNaN(year)) return false
  if (year && m === 2 && d === 29 && !(year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0))) return false
  return { md: `${pad(m)}-${pad(d)}`, year }
}

// Splits CSV/TSV text into rows of cells (handles quoted cells).
function splitRows(text) {
  const src = String(text || '').replace(/^﻿/, '')
  const firstLine = src.split(/\r?\n/, 1)[0] || ''
  const delim = firstLine.includes('\t') ? '\t' : (firstLine.split(';').length > firstLine.split(',').length ? ';' : ',')
  const rows = []
  let row = [], cell = '', q = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (q) {
      if (c === '"') { if (src[i + 1] === '"') { cell += '"'; i++ } else q = false }
      else cell += c
    } else if (c === '"') q = true
    else if (c === delim) { row.push(cell.trim()); cell = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(cell.trim()); rows.push(row); row = []; cell = ''
    } else cell += c
  }
  if (cell.trim() || row.length) { row.push(cell.trim()); rows.push(row) }
  return rows.filter(r => r.some(x => x))
}

const HEADER = {
  phone: /phone|mobile|number|msisdn|tel|contact|whatsapp/i,
  birthday: /birth|dob|bday|born/i,
  anniversary: /anniv|wedding|marri/i,
  first: /^first|given|other ?names?$/i,
  last: /^(last|sur|family)/i,
  name: /name/i
}

function headerMap(row) {
  const map = {}
  let hits = 0
  row.forEach((cell, i) => {
    const c = String(cell).trim()
    if (!c || c.length > 40 || /\d{3}/.test(c)) return
    for (const key of ['birthday', 'anniversary', 'first', 'last', 'name', 'phone']) {
      if (HEADER[key].test(c)) {
        if (map[key] === undefined) { map[key] = i; hits++ }
        return
      }
    }
  })
  return hits && map.phone !== undefined ? map : null
}

// Turns pasted or uploaded CSV text into contacts. Columns can come in any
// order with a header row (Name, Phone, Birthday, Anniversary), or without
// one: the phone number, then dates in order (birthday, anniversary), and the
// remaining text is the name.
function parseContactsText(text) {
  const rows = splitRows(text)
  const out = { contacts: [], invalid: [] }
  if (!rows.length) return out
  const map = headerMap(rows[0])
  const body = map ? rows.slice(1) : rows
  if (body.length > MAX_IMPORT_ROWS) throw new ContactError(413, `That file has ${body.length.toLocaleString()} rows. Import up to ${MAX_IMPORT_ROWS.toLocaleString()} at a time.`)
  body.forEach((row, i) => {
    const line = i + (map ? 2 : 1)
    let c
    if (map) {
      const at = k => (map[k] === undefined ? '' : (row[map[k]] || ''))
      const name = map.name !== undefined ? at('name') : [at('first'), at('last')].filter(Boolean).join(' ')
      c = { name, phone: at('phone'), birthday: at('birthday'), anniversary: at('anniversary') }
    } else {
      c = { name: '', phone: '', birthday: '', anniversary: '' }
      const names = []
      for (const cell of row) {
        if (!c.phone && normalizeContactPhone(cell)) c.phone = cell
        else if (cell && parseDay(cell)) {
          if (!c.birthday) c.birthday = cell
          else if (!c.anniversary) c.anniversary = cell
        } else if (cell && /[a-z]/i.test(cell)) names.push(cell)
      }
      c.name = names[0] || ''
    }
    const checked = checkContact(c)
    if (checked.error) out.invalid.push({ line, reason: checked.error, text: row.join(', ').slice(0, 120) })
    else out.contacts.push(checked.contact)
  })
  return out
}

// Validates one contact. Returns { contact } or { error }.
function checkContact(c) {
  const phone = normalizeContactPhone(c.phone)
  if (!phone) return { error: c.phone ? `"${String(c.phone).slice(0, 30)}" is not a phone number` : 'No phone number' }
  const name = String(c.name || '').replace(/\s+/g, ' ').trim().slice(0, 80)
  const contact = { phone, name, birthday: null, birthYear: null, anniversary: null, anniversaryYear: null }
  for (const k of ['birthday', 'anniversary']) {
    const v = parseDay(c[k])
    if (v === false) return { error: `${k === 'birthday' ? 'Birthday' : 'Anniversary'} "${String(c[k]).slice(0, 30)}" is not a date (use DD/MM/YYYY)` }
    if (v) { contact[k] = v.md; contact[k === 'birthday' ? 'birthYear' : 'anniversaryYear'] = v.year }
  }
  return { contact }
}

// --------------------------------------------------------------------------
// Groups
// --------------------------------------------------------------------------

function cleanName(raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim()
  if (!name) throw new ContactError(400, 'Give the group a name, e.g. "Parents JHS 2".')
  if (name.length > 60) throw new ContactError(400, 'Keep the group name under 60 characters.')
  return name
}

async function listGroups(user) {
  const userId = uid(user)
  const groups = await db.groups.find({ userId }, { sort: { createdAt: 1 } })
  const contacts = await db.contacts.find({ userId })
  const stats = new Map()
  for (const c of contacts) {
    const s = stats.get(c.groupId) || { count: 0, birthdays: 0, anniversaries: 0 }
    s.count++
    if (c.birthday) s.birthdays++
    if (c.anniversary) s.anniversaries++
    stats.set(c.groupId, s)
  }
  return groups.map(g => ({ id: g._id, name: g.name, createdAt: g.createdAt, ...(stats.get(g._id) || { count: 0, birthdays: 0, anniversaries: 0 }) }))
}

async function getGroup(user, groupId) {
  const g = await db.groups.findOne({ _id: String(groupId), userId: uid(user) })
  if (!g) throw new ContactError(404, 'Group not found.')
  return g
}

async function createGroup(user, body) {
  const userId = uid(user)
  const name = cleanName(body && body.name)
  if (await db.groups.count({ userId }) >= MAX_GROUPS) throw new ContactError(400, `You can have up to ${MAX_GROUPS} groups.`)
  if (await db.groups.findOne({ userId, name })) throw new ContactError(409, `You already have a group called "${name}".`)
  const g = await db.groups.insert({ userId, name })
  return { id: g._id, name: g.name, createdAt: g.createdAt, count: 0, birthdays: 0, anniversaries: 0 }
}

async function renameGroup(user, groupId, body) {
  const g = await getGroup(user, groupId)
  const name = cleanName(body && body.name)
  const clash = await db.groups.findOne({ userId: uid(user), name })
  if (clash && clash._id !== g._id) throw new ContactError(409, `You already have a group called "${name}".`)
  await db.groups.updateOne({ _id: g._id }, { $set: { name } })
  return { id: g._id, name }
}

async function deleteGroup(user, groupId) {
  const g = await getGroup(user, groupId)
  const contacts = await db.contacts.find({ groupId: g._id })
  for (const c of contacts) await db.contacts.deleteOne({ _id: c._id })
  await db.groups.deleteOne({ _id: g._id })
  return { deleted: true, contacts: contacts.length }
}

// --------------------------------------------------------------------------
// Contacts
// --------------------------------------------------------------------------

const view = c => ({ id: c._id, name: c.name || '', phone: c.phone, birthday: c.birthday || null, birthYear: c.birthYear || null, anniversary: c.anniversary || null, anniversaryYear: c.anniversaryYear || null })

async function listContacts(user, groupId, { q = '', limit = 50, skip = 0 } = {}) {
  const g = await getGroup(user, groupId)
  let rows = await db.contacts.find({ groupId: g._id }, { sort: { name: 1 } })
  const needle = String(q || '').trim().toLowerCase()
  if (needle) {
    const digits = needle.replace(/\D/g, '')
    rows = rows.filter(c => (c.name || '').toLowerCase().includes(needle) || (digits.length >= 3 && c.phone.includes(digits.replace(/^0/, ''))))
  }
  limit = Math.min(Math.max(Number(limit) || 50, 1), 500)
  skip = Math.max(Number(skip) || 0, 0)
  return { group: { id: g._id, name: g.name }, total: rows.length, contacts: rows.slice(skip, skip + limit).map(view) }
}

// Adds contacts to a group. A number already in the group is updated (a name
// or date given now fills in or replaces the old one), never duplicated.
async function addContacts(user, groupId, body) {
  const g = await getGroup(user, groupId)
  const userId = uid(user)
  let parsed
  if (body && typeof body.csv === 'string') parsed = parseContactsText(body.csv)
  else if (body && body.contact) {
    const checked = checkContact(body.contact)
    if (checked.error) throw new ContactError(400, checked.error + '.')
    parsed = { contacts: [checked.contact], invalid: [] }
  } else throw new ContactError(400, 'Send a CSV ("csv") or one contact ("contact").')

  // Merge repeats inside this import (last one wins for filled-in fields).
  const incoming = new Map()
  for (const c of parsed.contacts) {
    const prev = incoming.get(c.phone)
    incoming.set(c.phone, prev ? mergeFields(prev, c) : c)
  }
  const existing = new Map((await db.contacts.find({ groupId: g._id })).map(c => [c.phone, c]))
  const fresh = []
  let updated = 0, unchanged = 0
  for (const c of incoming.values()) {
    const old = existing.get(c.phone)
    if (!old) { fresh.push({ userId, groupId: g._id, ...c }); continue }
    const merged = mergeFields(old, c)
    const changed = ['name', 'birthday', 'birthYear', 'anniversary', 'anniversaryYear'].filter(k => (merged[k] || null) !== (old[k] || null))
    if (!changed.length) { unchanged++; continue }
    await db.contacts.updateOne({ _id: old._id }, { $set: Object.fromEntries(changed.map(k => [k, merged[k] || null])) })
    updated++
  }
  if (existing.size + fresh.length > MAX_GROUP_CONTACTS) throw new ContactError(400, `A group can hold up to ${MAX_GROUP_CONTACTS.toLocaleString()} contacts.`)
  if (fresh.length) await db.contacts.insertMany(fresh)
  return {
    added: fresh.length,
    updated,
    unchanged,
    repeated: parsed.contacts.length - incoming.size,
    invalid: parsed.invalid.slice(0, 50),
    invalidCount: parsed.invalid.length,
    total: existing.size + fresh.length
  }
}

function mergeFields(old, c) {
  const out = { ...old }
  if (c.name) out.name = c.name
  if (c.birthday) { out.birthday = c.birthday; out.birthYear = c.birthYear || null }
  if (c.anniversary) { out.anniversary = c.anniversary; out.anniversaryYear = c.anniversaryYear || null }
  return out
}

async function updateContact(user, groupId, contactId, body) {
  const g = await getGroup(user, groupId)
  const old = await db.contacts.findOne({ _id: String(contactId), groupId: g._id })
  if (!old) throw new ContactError(404, 'Contact not found.')
  const checked = checkContact({ phone: old.phone, ...body })
  if (checked.error) throw new ContactError(400, checked.error + '.')
  const c = checked.contact
  if (c.phone !== old.phone && await db.contacts.findOne({ groupId: g._id, phone: c.phone })) throw new ContactError(409, 'That number is already in this group.')
  const doc = await db.contacts.updateOne({ _id: old._id }, { $set: c })
  return view(doc)
}

async function deleteContact(user, groupId, contactId) {
  const g = await getGroup(user, groupId)
  const ok = await db.contacts.deleteOne({ _id: String(contactId), groupId: g._id })
  if (!ok) throw new ContactError(404, 'Contact not found.')
  return { deleted: true }
}

// Everyone in the given groups (deduplicated by phone). Groups that are not
// the user's are reported in missing, never read.
async function membersOf(userId, groupIds) {
  const ids = [...new Set((groupIds || []).map(String))]
  const members = new Map()
  const found = []
  const missing = []
  for (const id of ids) {
    const g = await db.groups.findOne({ _id: id, userId: String(userId) })
    if (!g) { missing.push(id); continue }
    found.push({ id: g._id, name: g.name })
    for (const c of await db.contacts.find({ groupId: g._id }, { sort: { createdAt: 1 } })) {
      if (!members.has(c.phone)) members.set(c.phone, { phone: c.phone, name: c.name || '' })
    }
  }
  return { members: [...members.values()], groups: found, missing }
}

module.exports = {
  ContactError,
  normalizeContactPhone,
  parseDay,
  parseContactsText,
  listGroups,
  getGroup,
  createGroup,
  renameGroup,
  deleteGroup,
  listContacts,
  addContacts,
  updateContact,
  deleteContact,
  membersOf,
  MAX_IMPORT_ROWS
}
