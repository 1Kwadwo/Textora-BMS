// One sign-up must cost one verification SMS, however many times the button
// is pressed or the request is retried.
const test = require('node:test')
const assert = require('node:assert')
const http = require('node:http')

process.env.NODE_ENV = 'test'
delete process.env.MONGODB_URI
process.env.WEB_PORT = '4019'

// Count every SMS the website asks Arkesel to send.
const smsModule = require('../web/src/services/sms')
const sent = []
const realSend = smsModule.sendSMS
smsModule.sendSMS = async (args) => {
  sent.push(args)
  return realSend(args)
}

const otpGuard = require('../web/src/services/otpGuard')
const { UserRepo } = require('../web/src/models')

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : ''
    const req = http.request(`http://localhost:4019${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
    }, res => {
      let data = ''
      res.on('data', c => { data += c })
      res.on('end', () => {
        let json = {}
        try { json = JSON.parse(data) } catch (e) { json = { raw: data } }
        resolve({ statusCode: res.statusCode, data: json })
      })
    })
    req.on('error', reject)
    req.end(payload)
  })
}

const otpSmsTo = phone => sent.filter(s => String(s.to).replace(/\D/g, '').endsWith(phone.slice(1)) && /verification code/.test(s.message))

test('sign-up verification SMS is sent once', async (t) => {
  const server = require('../web/server.js')
  t.after(async () => {
    if (server.closeAllConnections) server.closeAllConnections()
    server.close()
    await require('mongoose').disconnect().catch(() => {})
    setTimeout(() => process.exit(0), 300).unref()
  })
  await new Promise(r => setTimeout(r, 400))

  const stamp = Date.now()
  const email = `otp_${stamp}@kebsend.test`
  const phone = '026' + String(stamp).slice(-7)
  const password = 'Password123'

  await t.test('three quick clicks on "Create account" send one SMS', async () => {
    const results = await Promise.all([1, 2, 3].map(() =>
      request('POST', '/api/auth/register', { name: 'Ama', email, phone, password })))
    for (const r of results) {
      assert.strictEqual(r.statusCode, 200)
      assert.strictEqual(r.data.requiresVerification, true)
    }
    await new Promise(r => setTimeout(r, 50))
    assert.strictEqual(otpSmsTo(phone).length, 1)
  })

  const user = await UserRepo.findByEmail(email)
  const firstCode = user.verificationCode

  await t.test('signing up again keeps the same code and sends no new SMS', async () => {
    const r = await request('POST', '/api/auth/register', { name: 'Ama', email, phone, password })
    assert.strictEqual(r.statusCode, 200)
    assert.strictEqual((await UserRepo.findByEmail(email)).verificationCode, firstCode)
    assert.strictEqual(otpSmsTo(phone).length, 1)
  })

  await t.test('signing in to the unverified account sends no SMS', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await request('POST', '/api/auth/login', { email, password })
      assert.strictEqual(r.statusCode, 403)
      assert.strictEqual(r.data.requiresVerification, true)
    }
    assert.strictEqual((await UserRepo.findByEmail(email)).verificationCode, firstCode)
    assert.strictEqual(otpSmsTo(phone).length, 1)
  })

  await t.test('"Resend code" right away is refused with a wait time', async () => {
    const r = await request('POST', '/api/auth/resend-code', { email })
    assert.strictEqual(r.statusCode, 429)
    assert.ok(r.data.retryAfter > 0 && r.data.retryAfter <= 60)
    assert.strictEqual(otpSmsTo(phone).length, 1)
  })

  await t.test('the first code still verifies the account', async () => {
    const r = await request('POST', '/api/auth/verify-code', { email, code: firstCode })
    assert.strictEqual(r.statusCode, 200)
    assert.strictEqual(r.data.ok, true)
  })
})

test('otpGuard limits each phone to one SMS a minute and a few an hour', () => {
  otpGuard._reset()
  const phone = '233241234567'
  const t0 = 1_000_000_000
  assert.strictEqual(otpGuard.takeSmsSlot(phone, t0).ok, true)
  assert.strictEqual(otpGuard.takeSmsSlot(phone, t0 + 5_000).reason, 'cooldown')
  let ok = 1
  for (let i = 1; i <= 10; i++) if (otpGuard.takeSmsSlot(phone, t0 + i * 61_000).ok) ok++
  assert.strictEqual(ok, otpGuard.SMS_PER_HOUR)
  assert.strictEqual(otpGuard.takeSmsSlot(phone, t0 + 61 * 60_000).ok, true)
})

test('otpGuard reuses a code with time left and replaces an old one', () => {
  const now = Date.now()
  const live = otpGuard.codeFor({ verificationCode: '123456', verificationCodeExpiry: new Date(now + 10 * 60_000) }, now)
  assert.deepStrictEqual([live.code, live.reused], ['123456', true])
  const old = otpGuard.codeFor({ verificationCode: '123456', verificationCodeExpiry: new Date(now + 30_000) }, now)
  assert.strictEqual(old.reused, false)
  assert.match(old.code, /^\d{6}$/)
})

test('Arkesel v1 fallback only runs when v2 surely did not send', () => {
  const f = smsModule.safeToRetryOnV1
  assert.strictEqual(f({ code: 'ECONNABORTED' }), false) // timeout: v2 may have sent it
  assert.strictEqual(f({ code: 'ECONNRESET' }), false)
  assert.strictEqual(f({ response: { status: 500 } }), false)
  assert.strictEqual(f({ response: { status: 502 } }), false)
  assert.strictEqual(f({ response: { status: 422 } }), true) // rejected by v2
  assert.strictEqual(f({ code: 'ENOTFOUND' }), true) // never reached v2
})
