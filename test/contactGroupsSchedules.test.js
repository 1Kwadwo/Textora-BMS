const test = require('node:test')
const assert = require('node:assert')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kebsend-groups-'))
process.env.EMAIL_STORE_FILE = path.join(tmpDir, 'email-store.json')
process.env.EMAIL_PROVIDER = 'mock'
process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-0123456789abcdef'
delete process.env.MONGODB_URI
process.env.WEB_PORT = '4017'

const { UserRepo, SmsLogRepo } = require('../web/src/models')
const { hashPassword, generateToken } = require('../web/src/auth')
const contacts = require('../web/src/sms/contacts')
const engine = require('../web/src/sms/engine')
const scheduler = require('../web/src/sms/scheduler')

const sleep = ms => new Promise(r => setTimeout(r, ms))
function request(method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : ''
    const req = http.request(`http://localhost:4017${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(body ? { 'Content-Length': Buffer.byteLength(payload) } : {}), ...headers }
    }, res => {
      let data = ''
      res.on('data', c => (data += c))
      res.on('end', () => { let j = {}; try { j = JSON.parse(data) } catch (e) { j = { raw: data } } resolve({ status: res.statusCode, data: j }) })
    })
    req.on('error', reject)
    if (body) req.write(payload)
    req.end()
  })
}

let n = 0
async function makeUser(balance = 100) {
  const u = await UserRepo.create({ name: 'Ama Groups', email: `groups_${Date.now()}_${n++}@kebsend.test`, phone: '', passwordHash: await hashPassword('x'), initialBalance: balance, isVerified: true })
  await UserRepo.addSenderId(u._id || u.id, 'MYCHURCH')
  return UserRepo.findById(u._id || u.id)
}
const bal = async u => Number((await UserRepo.findById(u._id || u.id)).balance)

test('dates: Ghana day-first formats, words, ISO, and bad dates', () => {
  assert.deepStrictEqual(contacts.parseDay('25/12/1990'), { md: '12-25', year: 1990 })
  assert.deepStrictEqual(contacts.parseDay('05-03'), { md: '03-05', year: null })
  assert.deepStrictEqual(contacts.parseDay('1988-07-01'), { md: '07-01', year: 1988 })
  assert.deepStrictEqual(contacts.parseDay('12th March 1985'), { md: '03-12', year: 1985 })
  assert.deepStrictEqual(contacts.parseDay('Mar 12'), { md: '03-12', year: null })
  assert.deepStrictEqual(contacts.parseDay('29/02'), { md: '02-29', year: null })
  assert.strictEqual(contacts.parseDay(''), null)
  assert.strictEqual(contacts.parseDay('31/02/1990'), false)
  assert.strictEqual(contacts.parseDay('29/02/1990'), false, 'not a leap year')
  assert.strictEqual(contacts.parseDay('hello'), false)
})

test('CSV import: header in any order, no header, repeats and bad rows', () => {
  const a = contacts.parseContactsText('Full Name,Phone Number,Date of Birth,Wedding Anniversary\n"Mensah, Kofi",024 412 3456,25/12/1990,\nAma,0501234567,,14/02/2015\nNo Phone,,1/1/2000,\nBad Date,0277000111,40/13/2000,')
  assert.strictEqual(a.contacts.length, 2)
  assert.deepStrictEqual(a.contacts[0], { phone: '233244123456', name: 'Mensah, Kofi', birthday: '12-25', birthYear: 1990, anniversary: null, anniversaryYear: null })
  assert.strictEqual(a.contacts[1].anniversary, '02-14')
  assert.strictEqual(a.invalid.length, 2)
  const b = contacts.parseContactsText('0244123456;Yaw Boateng;3 June\n+44 7700 900123;John')
  assert.strictEqual(b.contacts[0].name, 'Yaw Boateng')
  assert.strictEqual(b.contacts[0].birthday, '06-03')
  assert.strictEqual(b.contacts[1].phone, '447700900123')
  const c = contacts.parseContactsText('First name,Surname,Mobile\nAbena,Owusu,0209998887')
  assert.strictEqual(c.contacts[0].name, 'Abena Owusu')
})

test('{name} personalisation drops the gap when there is no name', () => {
  assert.strictEqual(engine.personalize('Happy birthday, {firstname}!', 'Kofi Mensah'), 'Happy birthday, Kofi!')
  assert.strictEqual(engine.personalize('Happy birthday, {name}!', ''), 'Happy birthday!')
  assert.strictEqual(engine.personalize('Hi {name} see you Sunday', ''), 'Hi see you Sunday')
})

test('groups: save once, import, update instead of duplicate, only the owner can see', async () => {
  const u = await makeUser()
  const other = await makeUser()
  const g = await contacts.createGroup(u, { name: 'Parents JHS 2' })
  await assert.rejects(contacts.createGroup(u, { name: 'Parents JHS 2' }), /already have/)
  const r1 = await contacts.addContacts(u, g.id, { csv: 'name,phone\nKofi,0244123456\nAma,0501234567\nAma again,0501234567' })
  assert.strictEqual(r1.added, 2)
  assert.strictEqual(r1.repeated, 1)
  const r2 = await contacts.addContacts(u, g.id, { csv: 'name,phone,birthday\n,0244123456,25/12/1990' })
  assert.strictEqual(r2.added, 0)
  assert.strictEqual(r2.updated, 1)
  const list = await contacts.listContacts(u, g.id)
  assert.strictEqual(list.total, 2)
  const kofi = list.contacts.find(c => c.phone === '233244123456')
  assert.strictEqual(kofi.name, 'Kofi', 'an empty name in a later import keeps the old name')
  assert.strictEqual(kofi.birthday, '12-25')
  await assert.rejects(contacts.listContacts(other, g.id), /not found/)
  const groups = await contacts.listGroups(u)
  assert.strictEqual(groups[0].count, 2)
  assert.strictEqual(groups[0].birthdays, 1)
})

test('send to a group with {name}: one charge per person, personalised texts, one history row', async () => {
  const u = await makeUser(10)
  const g = await contacts.createGroup(u, { name: 'Church members' })
  await contacts.addContacts(u, g.id, { csv: 'name,phone\nKofi Mensah,0244123456\nAma Serwaa,0501234567' })
  const plan = await engine.planSend(u, { groupIds: [g.id], to: '0277000111, 0244123456', message: 'Hello {firstname}, service starts 9am.', senderId: 'MYCHURCH' })
  assert.ok(plan.ok)
  assert.strictEqual(plan.items.length, 3, 'a number in the group and typed again is sent once')
  assert.deepStrictEqual(plan.items.map(i => i.text).sort(), ['Hello Ama, service starts 9am.', 'Hello Kofi, service starts 9am.', 'Hello, service starts 9am.'])
  assert.strictEqual(plan.needed, 3)
  const out = await engine.executeSend(u, plan)
  assert.strictEqual(out.status, 200)
  assert.strictEqual(await bal(u), 7)
  const logs = await SmsLogRepo.listByUser(u._id || u.id)
  assert.strictEqual(logs.length, 1)
  assert.strictEqual(logs[0].recipients.length, 3)
})

test('scheduled sends: run when due, repeat weekly, skip when short of credits, cancel', async () => {
  const u = await makeUser(2)
  const g = await contacts.createGroup(u, { name: 'Parents JHS 2' })
  await contacts.addContacts(u, g.id, { csv: 'name,phone\nKofi,0244123456\nAma,0501234567' })
  const now = new Date('2026-12-15T10:00:00Z')
  await assert.rejects(scheduler.createSchedule(u, { groupIds: [g.id], message: 'x', sendAt: '2026-12-14T09:00', senderId: 'MYCHURCH' }, now), /passed/)
  const { schedule } = await scheduler.createSchedule(u, { groupIds: [g.id], message: 'PTA meeting {firstname}, Friday 9am', sendAt: '2026-12-18T09:00', repeat: 'weekly', senderId: 'MYCHURCH' }, now)
  assert.strictEqual(schedule.nextRunAt, '2026-12-18T09:00:00.000Z', 'Ghana time is GMT')
  assert.strictEqual(schedule.estimate.units, 2)

  assert.deepStrictEqual(await scheduler.runDueSchedules(new Date('2026-12-18T08:59:00Z')), [], 'not before time')
  const [run] = await scheduler.runDueSchedules(new Date('2026-12-18T09:00:20Z'))
  assert.strictEqual(run.ok, true)
  assert.strictEqual(run.recipients, 2)
  assert.strictEqual(await bal(u), 0)
  let [s] = await scheduler.listSchedules(u)
  assert.strictEqual(s.status, 'scheduled')
  assert.strictEqual(s.nextRunAt, '2026-12-25T09:00:00.000Z')
  assert.deepStrictEqual(await scheduler.runDueSchedules(new Date('2026-12-18T09:01:00Z')), [], 'runs once')

  const [poor] = await scheduler.runDueSchedules(new Date('2026-12-25T09:00:10Z'))
  assert.strictEqual(poor.ok, false)
  assert.match(poor.error, /Not enough credits/)
  ;[s] = await scheduler.listSchedules(u)
  assert.strictEqual(s.nextRunAt, '2027-01-01T09:00:00.000Z', 'a weekly schedule keeps going')

  await scheduler.cancelSchedule(u, s.id)
  ;[s] = await scheduler.listSchedules(u)
  assert.strictEqual(s.status, 'cancelled')
  assert.deepStrictEqual(await scheduler.runDueSchedules(new Date('2027-01-01T09:00:10Z')), [])
})

test('monthly repeat keeps the day, or the month\'s last day', () => {
  const anchor = new Date('2026-01-31T09:00:00Z')
  assert.strictEqual(scheduler.nextRunAfter('monthly', anchor, anchor, anchor).toISOString(), '2026-02-28T09:00:00.000Z')
  assert.strictEqual(scheduler.nextRunAfter('monthly', new Date('2026-02-28T09:00:00Z'), anchor, anchor).toISOString(), '2026-03-31T09:00:00.000Z')
})

test('birthdays: wished once on the day at the set time, retried after a top-up', async () => {
  const u = await makeUser(1)
  const g = await contacts.createGroup(u, { name: 'Members' })
  await contacts.addContacts(u, g.id, { csv: 'name,phone,birthday,anniversary\nKofi Mensah,0244123456,16/12/1990,\nAma,0501234567,16/12,16/12/2010\nYaw,0277000111,17/12/1991,' })
  const g2 = await contacts.createGroup(u, { name: 'Choir' })
  await contacts.addContacts(u, g2.id, { csv: 'name,phone,birthday\nKofi Mensah,0244123456,16/12/1990' })

  const t0 = new Date('2026-12-15T12:00:00Z')
  await scheduler.saveAutomation(u, 'birthday', { enabled: true, message: 'Happy birthday {firstname}!', sendTime: '08:00', senderId: 'MYCHURCH' }, t0)
  await scheduler.saveAutomation(u, 'anniversary', { enabled: true, message: 'Happy anniversary {name}!', sendTime: '09:00', senderId: 'MYCHURCH' }, t0)
  const info = await scheduler.getAutomations(u, t0)
  assert.strictEqual(info.birthday.enabled, true)
  assert.strictEqual(info.counts.birthday, 3)
  assert.ok(info.upcoming.some(p => p.kind === 'birthday' && p.name === 'Kofi Mensah' && p.inDays === 1 && p.years === 36))

  // 15 Dec after 08:00: nobody due today.
  let ran = await scheduler.runDueAutomations(t0)
  assert.strictEqual(ran.find(r => r.kind === 'birthday').sent, 0)

  // 16 Dec 07:00: before the send time.
  assert.deepStrictEqual(await scheduler.runDueAutomations(new Date('2026-12-16T07:00:00Z')), [])
  // 16 Dec 08:00: Kofi (in two groups) and Ama are due, 2 credits, balance is 1: nothing sent.
  ran = await scheduler.runDueAutomations(new Date('2026-12-16T08:00:05Z'))
  ran = ran.filter(r => r.userId === String(u._id || u.id))
  const b1 = ran.find(r => r.kind === 'birthday')
  assert.strictEqual(b1.ok, false)
  assert.match(b1.error, /Not enough credits/)
  assert.strictEqual(await bal(u), 1)

  await UserRepo.creditBalance(u._id || u.id, 10)
  ran = await scheduler.runDueAutomations(new Date('2026-12-16T08:31:00Z'))
  const b2 = ran.find(r => r.kind === 'birthday')
  assert.strictEqual(b2.ok, true)
  assert.strictEqual(b2.sent, 2)
  assert.strictEqual(ran.find(r => r.kind === 'anniversary'), undefined, 'anniversaries go at 09:00')
  ran = await scheduler.runDueAutomations(new Date('2026-12-16T09:05:00Z'))
  assert.strictEqual(ran.find(r => r.kind === 'anniversary').sent, 1)
  assert.strictEqual(await bal(u), 11 - 3)

  ran = await scheduler.runDueAutomations(new Date('2026-12-16T23:59:00Z'))
  assert.strictEqual(ran.find(r => r.kind === 'birthday').sent, 2)
  assert.strictEqual(await bal(u), 8, 'never wished twice the same year')
  const logs = await SmsLogRepo.listByUser(u._id || u.id)
  assert.deepStrictEqual(logs.map(l => l.source).sort(), ['anniversary', 'birthday'])
})

test('29 Feb birthdays are wished on 28 Feb in other years', async () => {
  const u = await makeUser(5)
  const g = await contacts.createGroup(u, { name: 'Leap' })
  await contacts.addContacts(u, g.id, { csv: 'name,phone,birthday\nEsi,0244123456,29/02/2000' })
  await scheduler.saveAutomation(u, 'birthday', { enabled: true, message: 'Happy birthday {name}!', sendTime: '08:00', senderId: 'MYCHURCH' }, new Date('2027-02-27T12:00:00Z'))
  await scheduler.runDueAutomations(new Date('2027-02-27T12:00:00Z'))
  const ran = await scheduler.runDueAutomations(new Date('2027-02-28T08:00:00Z'))
  assert.strictEqual(ran.find(r => r.userId === String(u._id || u.id)).sent, 1)
})

test('HTTP: groups, send to a group, schedule, automations need a login and stay per user', async () => {
  require('../web/server.js')
  await sleep(300)
  const u = await makeUser(20)
  const auth = { Authorization: `Bearer ${generateToken(u)}` }
  assert.strictEqual((await request('GET', '/api/dashboard/groups')).status, 401)

  const g = await request('POST', '/api/dashboard/groups', { name: 'Church members' }, auth)
  assert.strictEqual(g.status, 201)
  const gid = g.data.group.id
  const imp = await request('POST', `/api/dashboard/groups/${gid}/contacts`, { csv: 'Name,Phone,Birthday\nKofi,0244123456,1/1/1990\nAma,0501234567,\nx,123,' }, auth)
  assert.strictEqual(imp.data.added, 2)
  assert.strictEqual(imp.data.invalidCount, 1)

  const send = await request('POST', '/api/dashboard/send-sms', { groupIds: [gid], message: 'Hi {name}', senderId: 'MYCHURCH' }, auth)
  assert.strictEqual(send.status, 200, JSON.stringify(send.data))
  assert.strictEqual(send.data.units_debited, 2)

  const plain = await request('POST', '/api/dashboard/send-sms', { to: '0244123456', message: 'Plain', senderId: 'MYCHURCH' }, auth)
  assert.strictEqual(plain.status, 200)

  const sch = await request('POST', '/api/dashboard/schedules', { groupIds: [gid], message: 'Friday service', sendAt: new Date(Date.now() + 86400000).toISOString().slice(0, 16), repeat: 'weekly', senderId: 'MYCHURCH' }, auth)
  assert.strictEqual(sch.status, 201, JSON.stringify(sch.data))
  const list = await request('GET', '/api/dashboard/schedules', null, auth)
  assert.strictEqual(list.data.schedules[0].groups[0].name, 'Church members')

  const bad = await request('PUT', '/api/dashboard/automations/birthday', { enabled: true, message: 'Happy birthday', sendTime: '08:00', senderId: 'NOTMINE' }, auth)
  assert.strictEqual(bad.status, 403)
  const ok = await request('PUT', '/api/dashboard/automations/birthday', { enabled: true, message: 'Happy birthday {firstname}', sendTime: '07:30', senderId: 'MYCHURCH' }, auth)
  assert.strictEqual(ok.status, 200)
  const auto = await request('GET', '/api/dashboard/automations', null, auth)
  assert.strictEqual(auto.data.birthday.sendTime, '07:30')

  const stranger = await makeUser(0)
  const sAuth = { Authorization: `Bearer ${generateToken(stranger)}` }
  assert.strictEqual((await request('GET', `/api/dashboard/groups/${gid}`, null, sAuth)).status, 404)
  assert.strictEqual((await request('DELETE', `/api/dashboard/schedules/${sch.data.schedule.id}`, null, sAuth)).status, 404)
  assert.strictEqual((await request('POST', '/api/dashboard/send-sms', { groupIds: [gid], message: 'x' }, sAuth)).status, 404)
})

test.after(() => setTimeout(() => process.exit(0), 50))
