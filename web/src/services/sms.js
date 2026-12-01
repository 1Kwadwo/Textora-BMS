const axios = require('axios')

function isGhanaNumber(phone) {
  const cleaned = String(phone).replace(/\D/g, '')
  return cleaned.startsWith('233') || (cleaned.startsWith('0') && cleaned.length === 10)
}

function normalizeNumber(phone) {
  const cleaned = String(phone).replace(/[\s\-\(\)\+]/g, '')
  if (cleaned.startsWith('0') && cleaned.length === 10) {
    return '233' + cleaned.substring(1)
  }
  return cleaned
}

// Turns any common way of writing a Ghana mobile number (024 412 3456,
// +233 24 412 3456, 233244123456, 244123456) into one canonical form:
// 233XXXXXXXXX. Returns null when it is not a valid Ghana mobile number.
function toCanonicalGhanaPhone(phone) {
  if (phone === undefined || phone === null) return null
  let digits = String(phone).replace(/\D/g, '')
  if (digits.startsWith('00233')) digits = digits.slice(2)
  if (digits.startsWith('2330') && digits.length === 13) digits = '233' + digits.slice(4)
  if (digits.startsWith('0') && digits.length === 10) digits = '233' + digits.slice(1)
  if (digits.length === 9 && !digits.startsWith('0')) digits = '233' + digits
  if (!/^233[2-5]\d{8}$/.test(digits)) return null
  return digits
}

function isGsm7String(text) {
  const gsm7Chars =
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1BÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà\f^{}\\[~]|€"
  for (let i = 0; i < text.length; i++) {
    if (!gsm7Chars.includes(text[i])) return false;
  }
  return true
}

function calculateSMSUnits(message) {
  if (!message || message.length === 0) return 1
  const isGsm = isGsm7String(message)
  const len = message.length
  if (isGsm) {
    if (len <= 160) return 1
    return Math.ceil(len / 153)
  } else {
    if (len <= 70) return 1
    return Math.ceil(len / 67)
  }
}

// True only when an Arkesel v2 error means the message was certainly not
// accepted, so sending it through v1 cannot make a duplicate: v2 could not be
// reached at all, or it answered with a 4xx rejection. A timeout, a dropped
// connection or a 5xx can come after Arkesel already sent the SMS.
const NOT_SENT_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED'])
function safeToRetryOnV1(err) {
  if (!err) return false
  const status = err.response?.status
  if (status) return status >= 400 && status < 500
  return NOT_SENT_CODES.has(err.code)
}

async function sendSMS({ to, message, senderId = 'TXTORA' }) {
  const apiKey = process.env.ARKESEL_API_KEY
  const recipients = Array.isArray(to) ? to.map(normalizeNumber) : [normalizeNumber(to)]

  // Only mock when running the automated test runner (NODE_ENV=test).
  if (process.env.NODE_ENV === 'test') {
    console.log(`[SMS TEST MOCK] To: ${recipients.join(', ')} | From: ${senderId} | Msg: "${message}"`)
    return {
      status: 'success',
      code: '1000',
      message: 'Successfully sent (Simulated in Test Suite)',
      data: { recipients_count: recipients.length }
    }
  }

  // Fail closed: never report a fake success (and let the caller refund) if the carrier key is missing.
  if (!apiKey) {
    throw new Error('SMS gateway is not configured (ARKESEL_API_KEY missing). Message was not sent.')
  }

  try {
    const endpoint = 'https://sms.arkesel.com/api/v2/sms/send'
    const response = await axios.post(
      endpoint,
      {
        sender: senderId,
        message,
        recipients
      },
      {
        headers: {
          'api-key': apiKey,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    )

    return response.data
  } catch (err) {
    // Only try the old v1 API when v2 surely did not take the message. A
    // timeout or a server error can come after Arkesel already sent it, and a
    // v1 retry then sends the same SMS twice and is charged twice.
    if (!safeToRetryOnV1(err)) {
      const providerError = err.response?.data || { message: err.message }
      console.error('[ARKESEL GATEWAY ERROR v2, not retried]', providerError)
      throw new Error(providerError.message || JSON.stringify(providerError))
    }
    try {
      const v1Response = await axios.get('https://sms.arkesel.com/sms/api', {
        params: {
          action: 'send-sms',
          api_key: apiKey,
          to: recipients.join(','),
          from: senderId,
          sms: message,
          response: 'json'
        },
        timeout: 15000
      })
      return v1Response.data
    } catch (v1Err) {
      const providerError = err.response?.data || v1Err.response?.data || { message: err.message }
      console.error('[ARKESEL GATEWAY ERROR]', providerError)
      throw new Error(providerError.message || JSON.stringify(providerError))
    }
  }
}

module.exports = {
  isGhanaNumber,
  normalizeNumber,
  toCanonicalGhanaPhone,
  calculateSMSUnits,
  sendSMS,
  safeToRetryOnV1
}
