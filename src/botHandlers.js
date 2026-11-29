const fs = require('fs')
const path = require('path')
const { extractContactsFromFile, validateContactsFromText } = require('./contacts')
const { calculateSMSUnits, isGhanaNumber } = require('./pricing')
const { buildSenderIdKeyboard, validateSenderId } = require('./senderIds')
const {
  answerCallback,
  downloadTelegramFile,
  isDeveloperApprovalContext
} = require('./services/telegram')

const usersFilePath = path.join(__dirname, '..', 'users.json')

function loadUsers() {
  let users = []
  try {
    if (fs.existsSync(usersFilePath)) {
      users = JSON.parse(fs.readFileSync(usersFilePath, 'utf8'))
    }
  } catch (err) {
    console.log('Error loading users:', err.message)
  }

  // Seed from sender-ids.json to make sure we don't miss past users
  try {
    const senderIdsPath = path.join(__dirname, '..', 'sender-ids.json')
    if (fs.existsSync(senderIdsPath)) {
      const senderIds = JSON.parse(fs.readFileSync(senderIdsPath, 'utf8'))
      Object.keys(senderIds).forEach(id => {
        const numId = Number(id)
        if (!isNaN(numId) && !users.includes(numId)) {
          users.push(numId)
        }
      })
    }
  } catch (err) {
    console.log('Error seeding users from sender-ids.json:', err.message)
  }

  return users
}

function saveUsers(users) {
  try {
    fs.writeFileSync(usersFilePath, JSON.stringify(users, null, 2))
  } catch (err) {
    console.log('Error saving users:', err.message)
  }
}

const loadedUsersSet = new Set(loadUsers())

function rememberUser(userId) {
  const numId = Number(userId)
  if (!isNaN(numId) && !loadedUsersSet.has(numId)) {
    loadedUsersSet.add(numId)
    saveUsers([...loadedUsersSet])
  }
}

function registerBotHandlers({
  axios,
  bot,
  createCheckout,
  createSenderIdFeeCheckout,
  customSenderIdFeeGHS,
  forgetPendingSenderIdSession,
  genericSenderId,
  getVerifiedSenderIds,
  paymentProcessor,
  pendingSenderIdSessions,
  rememberVerifiedSenderId,
  userSessions,
  apiDevelopersStore,
  apiLogsStore,
  paymentSessionStore,
  initializePayment,
  rememberPaymentSession,
  API_RECHARGE_PLANS
}) {

  function senderIdKeyboard(userId) {

    return buildSenderIdKeyboard({
      customSenderIdFeeGHS,
      genericSenderId,
      getVerifiedSenderIds,
      userId
    })
  }

  function clearCustomSenderIdDetails(session) {

    delete session.senderId
    delete session.senderIdType
    delete session.senderIdFee
    delete session.senderIdFeePaid
    delete session.paymentPurpose
    delete session.senderVerificationStatus
    delete session.senderVerificationRequestId
    delete session.senderIdContactNumber
    delete session.senderIdUseCase
  }

  async function acceptContacts(ctx, session, contactResult) {

    if (contactResult.contacts.length === 0) {

      return ctx.reply(`
❌ No valid numbers found.

You can paste contacts or upload a .xlsx, .csv, .tsv, or .txt file.

Accepted formats include:
Local Ghana: 233541234567, 0541234567
International: +14155552671 (US), +447911123456 (UK)
    `)
    }

    session.contacts =
      contactResult.contacts

    session.contactValidation =
      {
        totalCandidates: contactResult.totalCandidates,
        duplicatesRemoved: contactResult.duplicates.length,
        invalidSkipped: contactResult.invalid.length
      }

    session.step =
      'waiting_for_message'

    const localCount = contactResult.contacts.filter(isGhanaNumber).length
    const internationalCount = contactResult.contacts.length - localCount

    return ctx.reply(`
✅ ${contactResult.contacts.length} valid unique contacts uploaded.
  🇬🇭 Ghana: ${localCount}
  🌍 International: ${internationalCount}

Duplicates removed: ${contactResult.duplicates.length}
Invalid entries skipped: ${contactResult.invalid.length}

Now type the SMS message you want to send.
  `)
  }

  bot.use((ctx, next) => {
    if (ctx.from && ctx.from.id && !ctx.from.is_bot) {
      rememberUser(ctx.from.id)
    }
    return next()
  })

  bot.start((ctx) => {
    if (ctx.from && ctx.from.id) {
      rememberUser(ctx.from.id)
    }

    const keyboard = [
      [
        {
          text: '📨 Send Bulk SMS',
          callback_data: 'send_bulk'
        }
      ],
      [
        {
          text: '🔑 Developer API',
          callback_data: 'dev_api_profile'
        }
      ],
      [
        {
          text: '📄 Docs & Terms',
          callback_data: 'docs_menu'
        }
      ],
      [
        {
          text: '📖 Help',
          callback_data: 'help'
        }
      ]
    ]

    if (isDeveloperApprovalContext(ctx)) {
      keyboard.push([
        {
          text: '📢 Admin Broadcast',
          callback_data: 'admin_broadcast'
        }
      ])
    }

    ctx.reply(
      `🚀 Welcome to Textora SMS

Choose an option below:`,
      {
        reply_markup: {
          inline_keyboard: keyboard
        }
      }
    )
  })

  bot.telegram.setMyCommands([
    {
      command: 'start',
      description: 'Open main menu'
    },
    {
      command: 'myid',
      description: 'Show your Telegram chat ID'
    },
    {
      command: 'apikey',
      description: 'View/manage your developer API key'
    },
    {
      command: 'balance',
      description: 'Check your API SMS credits balance'
    },
    {
      command: 'recharge',
      description: 'Purchase API SMS credits'
    },
    {
      command: 'docs',
      description: 'Download platform documents & terms'
    }
  ]).catch(err => {
    console.error('Failed to set bot commands:', err.message)
    const isUnauthorized =
      err.code === 401 ||
      (err.response && err.response.error_code === 401) ||
      (err.message && (err.message.includes('401') || err.message.toLowerCase().includes('unauthorized')))
    if (isUnauthorized) {
      console.error('Critical error: Telegram bot token is unauthorized (401). Exiting...')
      process.exit(1)
    }
  })

  bot.action('help', async (ctx) => {

    await answerCallback(ctx)

    ctx.reply(`
📌 TEXTORA SMS COMMANDS

/start - Open Menu
/myid - Show your Telegram chat ID
/apikey - View/manage your developer API key
/balance - Check your API SMS credits balance
/recharge - Purchase API SMS credits
/docs - Download developer API docs & terms

📨 Bulk SMS Flow:
1. Paste contacts or upload .xlsx, .csv, .tsv, or .txt contacts
2. Type message
3. Choose free ${genericSenderId}, reuse an approved custom sender ID, or create a new one
4. New custom sender IDs are free and need admin approval first
5. After sender ID approval, pay only the SMS cost
6. SMS sends after Paystack confirms the SMS payment

🔑 Developer API Flow:
1. Tap "🔑 Developer API" or send /apikey to generate your API Key.
2. Tap "Buy API Credits" or send /recharge to purchase prepaid SMS credits.
3. Call the API from your backend servers using your key!
  `)
  })

  async function sendDocsMenu(ctx) {
    return ctx.reply(
      `📄 *Textora Platform Documents*\n\n` +
      `Select a document below to download as PDF:`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '📥 Developer API Documentation', callback_data: 'download_docs' }],
            [{ text: '📥 Terms of Service & Privacy Policy', callback_data: 'download_terms' }],
            [{ text: '⬅️ Back to Main Menu', callback_data: 'back_to_main' }]
          ]
        }
      }
    )
  }

  bot.command('docs', async (ctx) => {
    return sendDocsMenu(ctx)
  })

  bot.command('terms', async (ctx) => {
    return sendDocsMenu(ctx)
  })

  bot.action('docs_menu', async (ctx) => {
    await answerCallback(ctx)
    return sendDocsMenu(ctx)
  })

  bot.action('download_docs', async (ctx) => {
    await answerCallback(ctx)
    await ctx.reply('⏳ Preparing file, sending now...')
    await ctx.replyWithDocument({
      source: path.join(__dirname, '..', 'Textora_Architecture_Documentation.pdf'),
      filename: 'Textora_Architecture_Documentation.pdf'
    })
  })

  bot.action('download_terms', async (ctx) => {
    await answerCallback(ctx)
    await ctx.reply('⏳ Preparing file, sending now...')
    await ctx.replyWithDocument({
      source: path.join(__dirname, '..', 'Textora_Legal_Terms.pdf'),
      filename: 'Textora_Legal_Terms.pdf'
    })
  })

  bot.action('back_to_main', async (ctx) => {
    await answerCallback(ctx)
    const keyboard = [
      [
        {
          text: '📨 Send Bulk SMS',
          callback_data: 'send_bulk'
        }
      ],
      [
        {
          text: '🔑 Developer API',
          callback_data: 'dev_api_profile'
        }
      ],
      [
        {
          text: '📄 Docs & Terms',
          callback_data: 'docs_menu'
        }
      ],
      [
        {
          text: '📖 Help',
          callback_data: 'help'
        }
      ]
    ]

    if (isDeveloperApprovalContext(ctx)) {
      keyboard.push([
        {
          text: '📢 Admin Broadcast',
          callback_data: 'admin_broadcast'
        }
      ])
    }

    return ctx.reply(
      `🚀 Welcome to Textora SMS\n\nChoose an option below:`,
      {
        reply_markup: {
          inline_keyboard: keyboard
        }
      }
    )
  })

  bot.command('myid', async (ctx) => {

    return ctx.reply(
      `Your Telegram chat ID is:
${ctx.chat.id}`
    )
  })

  bot.command('resume', async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only Textora admin can resume transactions.')
    }
    const reference = ctx.message.text.split(' ')[1]
    if (!reference) {
      return ctx.reply('Usage: /resume <transaction_reference>')
    }
    await ctx.reply(`⏳ Attempting manual resume for transaction: ${reference}...`)
    try {
      await paymentProcessor(reference, { isManualResume: true })
    } catch (err) {
      await ctx.reply(`❌ Resume failed: ${err.message}`)
    }
  })

  // Admin: list every web sender ID request still waiting for review, with
  // approve / reject buttons. Also picks up Paystack-paid requests that never
  // reached the bot because the customer didn't return to the website.
  bot.command(['pendingsids', 'pendingsenderids'], async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the KebSEND admin can view pending sender IDs.')
    }
    try {
      const tools = await loadWebSenderIdTools()
      const { TransactionRepo, SenderIdRequestRepo, UserRepo, fulfillSenderIdFee, buildSenderIdAlert, SENDER_ID_FEE_PREFIX } = tools

      const since = new Date(Date.now() - 14 * 24 * 3600 * 1000)
      const unpaid = await TransactionRepo.listPendingByPrefix(SENDER_ID_FEE_PREFIX, { since })
      let recovered = 0
      for (const tx of unpaid.slice(0, 20)) {
        try {
          const r = await fulfillSenderIdFee(tx.reference)
          if (r.created) recovered++
        } catch (err) {
          console.warn('[pendingsids] verify failed', tx.reference, err.message)
        }
      }

      const pending = await SenderIdRequestRepo.listPending(20)
      if (pending.length === 0) {
        return ctx.reply('No web sender ID requests are waiting for review.')
      }
      await ctx.reply(`📋 ${pending.length} web sender ID request(s) waiting for review${recovered ? ` (${recovered} recovered from Paystack just now)` : ''}:`)
      for (const request of pending) {
        const user = await UserRepo.findById(request.userId)
        const { text, replyMarkup } = buildSenderIdAlert({
          heading: 'PENDING SENDER ID REQUEST',
          user: user || {},
          senderId: request.senderId,
          purpose: request.purpose,
          requestId: String(request._id || request.id),
          feeAmountGHS: request.feeAmountGHS,
          paymentMethod: request.paymentMethod === 'paystack' ? 'Paystack MoMo / Card' : 'Wallet Balance',
          createdAt: request.createdAt
        })
        await ctx.reply(text, { parse_mode: 'HTML', reply_markup: replyMarkup })
      }
    } catch (err) {
      console.error('[pendingsids Error]', err)
      return ctx.reply(`Could not load pending sender IDs: ${err.message}`)
    }
  })

  // Admin: look up a web customer by name or email and show their sender ID
  // requests and sender ID fee payments, whatever state they're in.
  bot.command(['sidlookup', 'finduser'], async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the KebSEND admin can look up customers.')
    }
    const q = ctx.message.text.split(' ').slice(1).join(' ').trim()
    if (!q) return ctx.reply('Usage: /sidlookup <name, email or phone>')
    try {
      const { UserRepo, TransactionRepo, SenderIdRequestRepo, escapeTelegramHtml: e, buildSenderIdAlert } = await loadWebSenderIdTools()
      const users = await UserRepo.searchByNameOrEmail(q, 5)
      if (users.length === 0) return ctx.reply(`No web account matches "${q}". Try their email or phone number.`)
      for (const user of users) {
        const userId = String(user._id || user.id)
        const requests = await SenderIdRequestRepo.listByUser(userId)
        const txs = (await TransactionRepo.listByUser(userId, 30)).filter(t => String(t.reference || '').startsWith('sid_fee_'))
        const lines = [
          `👤 <b>${e(user.name)}</b> (<code>${e(user.email)}</code>)`,
          `📱 ${e(user.phone || 'no phone')} · Balance ₵${Number(user.balance || 0).toFixed(2)}`,
          `🆔 Active sender IDs: ${e((user.senderIds || []).join(', ') || 'none')}`,
          '',
          `<b>Sender ID requests:</b> ${requests.length === 0 ? 'none' : ''}`,
          ...requests.slice(0, 10).map(r => `• <code>${e(r.senderId)}</code> · ${e(r.status)} · ${e(new Date(r.createdAt).toLocaleString('en-GB', { timeZone: 'Africa/Accra' }))}`),
          '',
          `<b>Sender ID fee payments:</b> ${txs.length === 0 ? 'none' : ''}`,
          ...txs.slice(0, 10).map(t => `• ${e(String(t.paymentPurpose || '').split(':')[1] || '?')} · ₵${Number(t.amountGHS || 0).toFixed(2)} · ${e(t.status)} · ${e(new Date(t.createdAt).toLocaleString('en-GB', { timeZone: 'Africa/Accra' }))}`)
        ]
        await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' })
        for (const r of requests.filter(r => r.status === 'pending')) {
          const { text, replyMarkup } = buildSenderIdAlert({
            heading: 'PENDING SENDER ID REQUEST', user, senderId: r.senderId, purpose: r.purpose,
            requestId: String(r._id || r.id), feeAmountGHS: r.feeAmountGHS,
            paymentMethod: r.paymentMethod === 'paystack' ? 'Paystack MoMo / Card' : 'Wallet Balance', createdAt: r.createdAt
          })
          await ctx.reply(text, { parse_mode: 'HTML', reply_markup: replyMarkup })
        }
      }
    } catch (err) {
      console.error('[sidlookup Error]', err)
      return ctx.reply(`Lookup failed: ${err.message}`)
    }
  })

  // Admin: create + approve a sender ID for a web account in one step.
  // /grantsid <email or phone> <SENDERID>
  bot.command(['grantsid', 'addwebsid'], async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the KebSEND admin can add sender IDs.')
    }
    const parts = ctx.message.text.split(/\s+/).slice(1)
    if (parts.length < 2) return ctx.reply('Usage: /grantsid <email or phone> <SENDERID>\nExample: /grantsid citizen@gmail.com CITIZEN')
    const senderId = parts[parts.length - 1]
    const who = parts.slice(0, -1).join(' ')
    try {
      const { UserRepo, grantSenderId, isValidWebSenderId, escapeTelegramHtml: e } = await loadWebSenderIdTools()
      if (!isValidWebSenderId(senderId)) {
        return ctx.reply(`"${senderId}" isn't a valid sender ID. Use 3 to 11 letters or numbers, no emoji, spaces or symbols.`)
      }
      const users = await UserRepo.searchByNameOrEmail(who, 2)
      if (users.length === 0) return ctx.reply(`No web account matches "${who}".`)
      if (users.length > 1) return ctx.reply(`More than one account matches "${who}". Use their full email address.`)
      const user = users[0]
      if ((user.senderIds || []).map(s => String(s).toUpperCase()).includes(senderId.toUpperCase())) {
        return ctx.reply(`${user.name} already has ${senderId.toUpperCase()}.`)
      }
      const r = await grantSenderId({ userId: String(user._id || user.id), senderId })
      if (!r.ok) return ctx.reply(`Could not add sender ID (${r.reason}).`)
      const smsLine = r.sms.ok ? `📲 SMS sent to ${e(r.sms.phone)}` : `⚠️ SMS not sent (${e(r.sms.reason)})`
      return ctx.reply(
        `✅ <b>Sender ID Approved</b>\n\n` +
        `• <b>Sender ID:</b> <code>${e(r.request.senderId)}</code>\n` +
        `• <b>Account:</b> ${e(user.name)} (${e(user.email)})\n` +
        `• ${r.linkedPayment ? 'Linked to their paid ₵ fee' : 'No unused fee payment found (added free)'}\n` +
        `• ${smsLine}`,
        { parse_mode: 'HTML' }
      )
    } catch (err) {
      console.error('[grantsid Error]', err)
      return ctx.reply(`Could not add sender ID: ${err.message}`)
    }
  })

  // Admin: move a customer's Telegram-bot sender ID onto their web account,
  // then SMS + email them that it's onboarded. Previews first; add "confirm" to apply.
  // /onboardsid <email or phone> <SENDERID> [confirm]
  bot.command(['onboardsid', 'movesid'], async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the KebSEND admin can add sender IDs.')
    }
    let parts = ctx.message.text.split(/\s+/).slice(1)
    const confirm = parts.length > 0 && parts[parts.length - 1].toLowerCase() === 'confirm'
    if (confirm) parts = parts.slice(0, -1)
    if (parts.length < 2) {
      return ctx.reply('Usage: /onboardsid <email or phone> <SENDERID> [confirm]\nExample: /onboardsid kofi@gmail.com ACCI-BETHEL\nRun it once to preview, then again with "confirm" at the end.')
    }
    const senderId = parts[parts.length - 1].toUpperCase()
    const who = parts.slice(0, -1).join(' ')
    try {
      const { UserRepo, grantSenderId, isValidBotSenderId, escapeTelegramHtml: e } = await loadWebSenderIdTools()
      if (!isValidBotSenderId(senderId)) {
        return ctx.reply(`"${senderId}" isn't a valid sender ID (3 to 11 characters, letters, numbers or a hyphen).`)
      }
      const users = await UserRepo.searchByNameOrEmail(who, 2)
      if (users.length === 0) return ctx.reply(`No web account matches "${who}". They need to sign up on kebsend.com first.`)
      if (users.length > 1) return ctx.reply(`More than one account matches "${who}". Use their full email address.`)
      const user = users[0]
      if ((user.senderIds || []).map(s => String(s).toUpperCase()).includes(senderId)) {
        return ctx.reply(`${user.name} already has ${senderId} on the website.`)
      }

      // Where the ID lives on the Telegram bot side (for the admin to check).
      let botOwners = []
      try {
        const { mongoose } = require('../web/src/db')
        const esc = senderId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        botOwners = await mongoose.connection.db.collection('bot_sender_ids')
          .find({ senderIds: { $regex: `^${esc}$`, $options: 'i' } }).toArray()
      } catch (err) {
        console.warn('[onboardsid] bot lookup failed', err.message)
      }
      const botLine = botOwners.length
        ? `Approved on the bot for Telegram user ${botOwners.map(d => e(String(d.userId))).join(', ')}`
        : 'Not found on the bot side'

      if (!confirm) {
        return ctx.reply(
          `🔎 <b>Preview: move sender ID to website</b>\n\n` +
          `• <b>Sender ID:</b> <code>${e(senderId)}</code>\n` +
          `• <b>Bot:</b> ${botLine}\n` +
          `• <b>Web account:</b> ${e(user.name)} (${e(user.email)})\n` +
          `• <b>Phone:</b> ${e(user.phone || 'none')}\n\n` +
          `This adds ${e(senderId)} to the account (free) and sends them an SMS and an email saying it has been onboarded.\n` +
          `To go ahead, send:\n<code>/onboardsid ${e(user.email)} ${e(senderId)} confirm</code>`,
          { parse_mode: 'HTML' }
        )
      }

      const r = await grantSenderId({
        userId: String(user._id || user.id),
        senderId,
        purpose: 'Moved from the Telegram bot',
        fromBot: true,
        buildMessage: (firstName, request) =>
          `${firstName ? `Hi ${firstName}, ` : ''}your sender ID "${request.senderId}" has been onboarded successfully on the KebSEND website. Log in at kebsend.com and open Sender IDs to start using it.`
      })
      if (!r.ok) return ctx.reply(`Could not add sender ID (${r.reason}).`)

      const { sendSenderIdOnboardedEmail } = require('../web/src/services/email')
      const mail = user.email
        ? await sendSenderIdOnboardedEmail({ to: user.email, name: user.name, senderId: r.request.senderId })
        : { ok: false, error: 'no email on account' }

      const smsLine = r.sms.ok ? `📲 SMS sent to ${e(r.sms.phone)}` : `⚠️ SMS not sent (${e(r.sms.reason)})`
      const mailLine = mail.ok ? `📧 Email sent to ${e(user.email)}` : `⚠️ Email not sent (${e(mail.error)})`
      return ctx.reply(
        `✅ <b>Sender ID onboarded on the website</b>\n\n` +
        `• <b>Sender ID:</b> <code>${e(r.request.senderId)}</code>\n` +
        `• <b>Account:</b> ${e(user.name)} (${e(user.email)})\n` +
        `• ${smsLine}\n` +
        `• ${mailLine}`,
        { parse_mode: 'HTML' }
      )
    } catch (err) {
      console.error('[onboardsid Error]', err)
      return ctx.reply(`Could not onboard sender ID: ${err.message}`)
    }
  })

  // Admin: remove the shared generic sender ID (TXTORA) from every web account
  // except the allowed emails. "/removetxtora" previews, "/removetxtora confirm" applies.
  bot.command('removetxtora', async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the KebSEND admin can change sender IDs.')
    }
    const confirm = /\bconfirm\b/i.test(ctx.message.text)
    try {
      const { UserRepo, genericSenderId, genericSenderAllowedEmails } = await loadWebSenderIdTools()
      const sid = genericSenderId()
      const keep = genericSenderAllowedEmails()
      const r = await UserRepo.removeSenderIdFromAll(sid, { exceptEmails: keep, dryRun: !confirm })
      const sample = r.emails.slice(0, 15).join('\n')
      if (!confirm) {
        return ctx.reply(
          `Preview: ${r.count} web account(s) still have ${sid} saved. They already can't send from it; this only cleans up the saved data.\n` +
          `Kept for: ${keep.join(', ')}\n\n${sample}${r.count > 15 ? '\n…' : ''}\n\nSend "/removetxtora confirm" to remove it.`
        )
      }
      return ctx.reply(`✅ Removed ${sid} from ${r.count} web account(s). Kept for: ${keep.join(', ')}.`)
    } catch (err) {
      console.error('[removetxtora Error]', err)
      return ctx.reply(`Could not update sender IDs: ${err.message}`)
    }
  })

  bot.command('bypass', async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only Textora admin can bypass payment verification.')
    }
    const reference = ctx.message.text.split(' ')[1]
    if (!reference) {
      return ctx.reply('Usage: /bypass <transaction_reference>')
    }
    await ctx.reply(`⏳ Attempting bypass verification for transaction: ${reference}...`)
    try {
      await paymentProcessor(reference, { isBypassVerification: true })
    } catch (err) {
      await ctx.reply(`❌ Bypass failed: ${err.message}`)
    }
  })

  bot.command('apikey', async (ctx) => {
    const userId = ctx.from.id
    const name = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim()
    const dev = await apiDevelopersStore.createOrGetDeveloper(userId, name)

    return ctx.reply(
      `🔑 *Textora Developer Profile*\n\n` +
      `👤 *Name:* ${dev.name}\n` +
      `💰 *Prepaid SMS Balance:* ${dev.balance} units\n` +
      `🔑 *API Key:* \`${dev.apiKey}\`\n\n` +
      `⚠️ *Keep this key secret!* Do not share it.\n\n` +
      `Use this key in your API request headers as:\n` +
      `\`Authorization: Bearer ${dev.apiKey}\`\n\n` +
      `To recharge your balance, click *Buy API Credits* below or type \`/recharge\`.`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Regenerate API Key', callback_data: 'regenerate_api_key' }],
            [{ text: '💳 Buy API Credits', callback_data: 'buy_api_credits' }],
            [{ text: '📄 View Usage Logs', callback_data: 'view_api_logs' }]
          ]
        }
      }
    )
  })

  bot.command('balance', async (ctx) => {
    const userId = ctx.from.id
    const dev = await apiDevelopersStore.getDeveloperByUserId(userId)
    if (!dev) {
      return ctx.reply('You do not have a developer API profile yet. Send /apikey to create one.')
    }
    return ctx.reply(`💰 *Your prepaid developer API balance:* ${dev.balance} SMS units.`)
  })

  bot.command('recharge', async (ctx) => {
    const userId = ctx.from.id
    const name = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim()

    await apiDevelopersStore.createOrGetDeveloper(userId, name)

    const keyboard = API_RECHARGE_PLANS.map(plan => [{
      text: `GHS ${plan.priceGHS} (${plan.credits} units)`,
      callback_data: `buy_plan_${plan.id}`
    }])

    return ctx.reply(
      `💳 *Select an API SMS Package to Recharge:*`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: keyboard
        }
      }
    )
  })

  bot.action('dev_api_profile', async (ctx) => {
    await answerCallback(ctx)
    const userId = ctx.from.id
    const name = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim()
    const dev = await apiDevelopersStore.createOrGetDeveloper(userId, name)

    return ctx.reply(
      `🔑 *Textora Developer Profile*\n\n` +
      `👤 *Name:* ${dev.name}\n` +
      `💰 *Prepaid SMS Balance:* ${dev.balance} units\n` +
      `🔑 *API Key:* \`${dev.apiKey}\`\n\n` +
      `⚠️ *Keep this key secret!* Do not share it.\n\n` +
      `Use this key in your API request headers as:\n` +
      `\`Authorization: Bearer ${dev.apiKey}\`\n\n` +
      `To recharge your balance, click *Buy API Credits* below or type \`/recharge\`.`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: [
            [{ text: '🔄 Regenerate API Key', callback_data: 'regenerate_api_key' }],
            [{ text: '💳 Buy API Credits', callback_data: 'buy_api_credits' }],
            [{ text: '📄 View Usage Logs', callback_data: 'view_api_logs' }]
          ]
        }
      }
    )
  })

  bot.action('view_api_logs', async (ctx) => {
    await answerCallback(ctx)
    const userId = ctx.from.id
    const logs = await apiLogsStore.getApiUsageLogs(userId)
    if (logs.length === 0) {
      return ctx.reply('No API usage logs found for your developer profile.')
    }

    const recentLogs = logs.slice(-10).reverse()
    let text = `📄 *Recent API SMS Usage Logs (Last 10)*\n\n`
    recentLogs.forEach((log, idx) => {
      const date = new Date(log.timestamp).toLocaleDateString()
      text += `${idx + 1}. *${date}* - Sent *${log.recipientsCount}* SMS `
      text += `(Debited: *${log.unitsDebited}* units, Bal: *${log.remainingBalance}*)\n`
      text += `   _"${log.message.substring(0, 30)}${log.message.length > 30 ? '...' : ''}"_\n\n`
    })

    return ctx.reply(text, { parse_mode: 'Markdown' })
  })

  bot.action('regenerate_api_key', async (ctx) => {
    await answerCallback(ctx)
    const userId = ctx.from.id
    const dev = await apiDevelopersStore.regenerateApiKey(userId)
    if (!dev) {
      return ctx.reply('Developer profile not found.')
    }

    return ctx.reply(
      `✅ *API Key Regenerated!*\n\n` +
      `Your new API Key is:\n\`${dev.apiKey}\`\n\n` +
      `Make sure to update this key in your backend integrations.`,
      { parse_mode: 'Markdown' }
    )
  })

  bot.action('buy_api_credits', async (ctx) => {
    await answerCallback(ctx)
    const keyboard = API_RECHARGE_PLANS.map(plan => [{
      text: `GHS ${plan.priceGHS} (${plan.credits} units)`,
      callback_data: `buy_plan_${plan.id}`
    }])

    return ctx.reply(
      `💳 *Select an API SMS Package to Recharge:*`,
      {
        parse_mode: 'Markdown',
        reply_markup: {
          inline_keyboard: keyboard
        }
      }
    )
  })

  bot.action(/^buy_plan_(\d+)$/, async (ctx) => {
    await answerCallback(ctx)
    const planId = parseInt(ctx.match[1], 10)
    const plan = API_RECHARGE_PLANS.find(p => p.id === planId)
    if (!plan) {
      return ctx.reply('Invalid package selection.')
    }

    const userId = ctx.from.id
    const name = `${ctx.from.first_name || ''} ${ctx.from.last_name || ''}`.trim()
    await apiDevelopersStore.createOrGetDeveloper(userId, name)
    const price = plan.priceGHS.toFixed(2)
    const credits = plan.credits

    await ctx.reply(`⏳ Creating recharge checkout for ${credits} SMS units (₵${price})...`)

    try {
      const session = {
        price,
        credits,
        chatId: ctx.chat.id,
        userId: userId,
        paymentPurpose: 'textora_api_recharge',
        status: 'pending',
        step: 'waiting_for_payment'
      }

      const payment = await initializePayment(userId, session)
      if (!payment?.authorization_url || !payment?.reference) {
        throw new Error('Paystack did not return a checkout URL.')
      }

      await rememberPaymentSession(payment.reference, session)

      return ctx.reply(
        `💳 *API Recharge Checkout Ready!*\n\n` +
        `Amount: ₵${price}\n` +
        `Credits: ${credits} SMS units\n` +
        `Reference: \`${payment.reference}\`\n\n` +
        `Click the button below to pay via Mobile Money / Card:`,
        {
          parse_mode: 'Markdown',
          reply_markup: {
            inline_keyboard: [
              [{ text: '💸 Pay ₵' + price, url: payment.authorization_url }],
              [{ text: '🔄 Check Payment Status', callback_data: `check_payment_${payment.reference}` }]
            ]
          }
        }
      )
    } catch (err) {
      console.log('API RECHARGE PAYMENT INIT ERROR:', err.message)
      return ctx.reply(`❌ Failed to initialize payment: ${err.message}`)
    }
  })

  bot.action(/^approve_recharge_(.+)$/, async (ctx) => {
    await answerCallback(ctx)

    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only Textora admins can approve recharges.')
    }

    const reference = ctx.match[1]
    const session = await paymentSessionStore.getSession(reference)
    if (!session) {
      return ctx.reply('Recharge session was not found or has already been approved.')
    }

    const dev = await apiDevelopersStore.creditDeveloperBalance(session.userId, session.credits)
    await paymentSessionStore.forgetSession(reference)

    const newBalance = dev ? dev.balance : session.credits
    const apiKey = dev ? dev.apiKey : ''

    await ctx.editMessageText(
      `✅ *Recharge Approved!*\n\n` +
      `Developer ID: \`${session.userId}\`\n` +
      `Credited: ${session.credits} units\n` +
      `New Prepaid Balance: ${newBalance} units\n` +
      (apiKey ? `API Key: \`${apiKey}\`` : ''),
      { parse_mode: 'Markdown' }
    )

    try {
      await bot.telegram.sendMessage(
        session.chatId,
        `🎉 *API Recharge Successful!*\n\n` +
        `Your account has been credited with *${session.credits}* SMS credits.\n` +
        `New Prepaid Balance: *${newBalance}* units.\n` +
        (apiKey ? `API Key: \`${apiKey}\`\n\n` : '\n') +
        `Thank you for using Textora API!`
      )
    } catch (err) {
      console.log('Failed to notify developer of approved recharge:', err.message)
    }
  })

  bot.command('credit', async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only Textora admins can credit developer balances.')
    }

    const text = (ctx.message?.text || '').trim()
    const parts = text.split(/\s+/)
    if (parts.length < 3) {
      return ctx.reply(
        `ℹ️ *Usage:* \`/credit <Developer_ID> <credits>\`\n\n` +
        `Example:\n\`/credit 7239869241 400\``,
        { parse_mode: 'Markdown' }
      )
    }

    const targetUserId = parts[1].trim()
    const amount = Number(parts[2])
    if (isNaN(amount) || amount <= 0) {
      return ctx.reply('❌ Amount must be a positive number of credits.')
    }

    const dev = await apiDevelopersStore.creditDeveloperBalance(targetUserId, amount)
    if (!dev) {
      return ctx.reply(`❌ Could not credit developer \`${targetUserId}\`.`, { parse_mode: 'Markdown' })
    }

    await ctx.reply(
      `✅ *Successfully Credited!*\n\n` +
      `Developer ID: \`${dev.userId}\`\n` +
      `Amount Credited: *${amount}* units\n` +
      `New Prepaid Balance: *${dev.balance}* units\n` +
      `API Key: \`${dev.apiKey}\``,
      { parse_mode: 'Markdown' }
    )

    try {
      await bot.telegram.sendMessage(
        targetUserId,
        `🎉 *API Account Credited!*\n\n` +
        `Your account has been credited with *${amount}* SMS units by Textora Admin.\n` +
        `New Prepaid Balance: *${dev.balance}* units.\n` +
        `API Key: \`${dev.apiKey}\`\n\n` +
        `Base URL: \`${(process.env.PUBLIC_BASE_URL || 'https://kebsend.com').replace(/\/$/, '')}\`\n` +
        `Endpoint: \`POST /api/v1/send-sms\``,
        { parse_mode: 'Markdown' }
      )
    } catch (err) {
      console.log('Failed to notify developer of admin credit:', err.message)
    }
  })

  bot.command('addsender', async (ctx) => {
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only Textora admins can add custom sender IDs.')
    }

    const text = (ctx.message?.text || '').trim()
    const parts = text.split(/\s+/)
    if (parts.length < 3) {
      return ctx.reply(
        `ℹ️ *Usage:* \`/addsender <Developer_ID> <Sender_ID>\`\n\n` +
        `Example:\n\`/addsender 7239869241 BRANDNAME\``,
        { parse_mode: 'Markdown' }
      )
    }

    const targetUserId = parts[1].trim()
    const cleanSenderId = parts[2].trim().toUpperCase()

    const { validateSenderId } = require('./senderIds')
    const validation = validateSenderId(cleanSenderId)
    if (!validation.valid) {
      return ctx.reply(`❌ Invalid Sender ID: ${validation.message}`)
    }

    rememberVerifiedSenderId(targetUserId, cleanSenderId)

    await ctx.reply(
      `✅ *Sender ID Assigned!*\n\n` +
      `Developer ID: \`${targetUserId}\`\n` +
      `Sender ID: \`${cleanSenderId}\`\n\n` +
      `The developer can now pass \`"senderId": "${cleanSenderId}"\` in their API requests.`,
      { parse_mode: 'Markdown' }
    )

    try {
      await bot.telegram.sendMessage(
        targetUserId,
        `🎉 *Sender ID Approved!*\n\n` +
        `Your custom Sender ID *${cleanSenderId}* is now active on your API account.\n\n` +
        `You can use it in your API requests by including:\n` +
        `\`"senderId": "${cleanSenderId}"\` in your JSON payload to \`POST /api/v1/send-sms\`.`,
        { parse_mode: 'Markdown' }
      )
    } catch (err) {
      console.log('Failed to notify developer of approved sender ID:', err.message)
    }
  })

  bot.action(/^reject_recharge_(.+)$/, async (ctx) => {
    await answerCallback(ctx)

    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only Textora admins can reject recharges.')
    }

    const reference = ctx.match[1]
    const session = await paymentSessionStore.getSession(reference)
    if (!session) {
      return ctx.reply('Recharge session was not found or has already been handled.')
    }

    await paymentSessionStore.forgetSession(reference)

    await ctx.editMessageText(
      `❌ *Recharge Rejected*\n\n` +
      `Developer ID: \`${session.userId}\`\n` +
      `Amount: ₵${session.price}\n` +
      `Credits: ${session.credits} units`,
      { parse_mode: 'Markdown' }
    )

    try {
      await bot.telegram.sendMessage(
        session.chatId,
        `❌ Your API recharge request for *${session.credits}* credits (₵${session.price}) has been rejected/cancelled by the admin.`
      )
    } catch (err) {
      console.log('Failed to notify developer of rejected recharge:', err.message)
    }
  })


  bot.action('admin_broadcast', async (ctx) => {
    await answerCallback(ctx)
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the Textora admin can send broadcasts.')
    }

    const userId = ctx.from.id
    userSessions[userId] = {
      step: 'waiting_for_broadcast_content',
      userId,
      chatId: ctx.chat.id
    }

    return ctx.reply(
      '📢 *Admin Broadcast*\n\n' +
      'Please type the message you want to broadcast, or upload an image/picture with a caption. To cancel, type *cancel*.'
    )
  })

  bot.action('confirm_send_broadcast', async (ctx) => {
    await answerCallback(ctx)
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the Textora admin can send broadcasts.')
    }

    const userId = ctx.from.id
    const session = userSessions[userId]
    if (!session || session.step !== 'confirming_broadcast') {
      return ctx.reply('No active broadcast session found.')
    }

    await ctx.reply('⏳ Dispatching broadcast to all users...')

    const users = [...loadedUsersSet]
    let successCount = 0
    let failCount = 0

    for (const targetId of users) {
      try {
        if (session.broadcastType === 'photo') {
          await bot.telegram.sendPhoto(targetId, session.broadcastPhotoId, {
            caption: session.broadcastCaption
          })
        } else {
          await bot.telegram.sendMessage(targetId, session.broadcastText)
        }
        successCount++
      } catch (err) {
        console.log(`Failed to send broadcast to ${targetId}:`, err.message)
        failCount++
      }
    }

    delete userSessions[userId]

    return ctx.reply(
      `✅ *Broadcast Complete*\n\n` +
      `👥 Total recipients: ${users.length}\n` +
      `🎉 Successfully sent: ${successCount}\n` +
      `❌ Failed (blocked/inactive): ${failCount}`
    )
  })

  bot.action('cancel_broadcast', async (ctx) => {
    await answerCallback(ctx)
    const userId = ctx.from.id
    delete userSessions[userId]
    return ctx.reply('Broadcast cancelled.')
  })

  bot.action('send_bulk', async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id

    userSessions[userId] = {
      step: 'waiting_for_contacts',
      userId,
      chatId: ctx.chat.id
    }

    ctx.reply(`
📨 Send your contacts.

Paste contacts or upload a .xlsx, .csv, .tsv, or .txt file.

Accepted formats:
233541234567
0541234567
+233201234567
233201234567

Textora will validate Ghana numbers, convert them to 233 format, remove repeated numbers, and skip invalid entries.
  `)
  })

  bot.action(/^check_payment_(.+)$/, async (ctx) => {

    await answerCallback(ctx)

    const reference =
      ctx.match[1]

    await ctx.reply('⏳ Checking payment...')

    await paymentProcessor(reference)
  })

  bot.action('use_generic_sender_id', async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const session = userSessions[userId]

    if (!session || session.step !== 'waiting_for_sender_choice') {
      return ctx.reply('Start again with /start to send a new bulk SMS.')
    }

    session.senderId = genericSenderId
    session.senderIdType = 'generic'
    session.senderIdFee = 0
    session.senderVerificationStatus = 'verified'

    return createCheckout(ctx, userId, session)
  })

  bot.action(/^use_verified_sender_id_(\d+)$/, async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const session = userSessions[userId]
    const senderId =
      getVerifiedSenderIds(userId)[Number(ctx.match[1])]

    if (!session || session.step !== 'waiting_for_sender_choice' || !senderId) {
      return ctx.reply('Start again with /start to send a new bulk SMS.')
    }

    session.senderId = senderId
    session.senderIdType = 'verified_custom'
    session.senderIdFee = 0
    session.senderVerificationStatus = 'verified'

    return createCheckout(ctx, userId, session)
  })

  bot.action(/^approve_sender_(.+)$/, async (ctx) => {

    await answerCallback(ctx)

    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the Textora admin can approve sender IDs.')
    }

    const requestId =
      ctx.match[1]

    let session =
      pendingSenderIdSessions[requestId]

    if (!session) {
      try {
        const { mongoose, getMongoStatus } = require('../web/src/db')
        if (getMongoStatus && getMongoStatus()) {
          const doc = await mongoose.connection.db.collection('bot_pending_sender_id_sessions').findOne({ requestId })
          if (doc && doc.session) session = doc.session
        }
      } catch (e) {}
    }

    if (!session) {
      return ctx.reply('Sender ID request was not found or has already been handled.')
    }

    forgetPendingSenderIdSession(requestId)

    session.senderVerificationStatus = 'verified'
    session.senderIdFee = 0
    session.paymentPurpose = 'textora_bulk_sms'
    userSessions[session.userId] = session
    rememberVerifiedSenderId(session.userId, session.senderId)

    await ctx.reply(
      `Approved sender ID ${session.senderId}. Textora is creating checkout for the customer.`
    )

    await bot.telegram.sendMessage(
      session.chatId,
      `✅ Sender ID verified.

Sender ID:
${session.senderId}

Creating your final checkout now...`
    )

    return createCheckout(
      {
        reply: (message, extra) => bot.telegram.sendMessage(session.chatId, message, extra)
      },
      session.userId,
      session
    )
  })

  bot.action(/^reject_sender_(.+)$/, async (ctx) => {

    await answerCallback(ctx)

    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the Textora admin can reject sender IDs.')
    }

    const requestId =
      ctx.match[1]

    let session =
      pendingSenderIdSessions[requestId]

    if (!session) {
      try {
        const { mongoose, getMongoStatus } = require('../web/src/db')
        if (getMongoStatus && getMongoStatus()) {
          const doc = await mongoose.connection.db.collection('bot_pending_sender_id_sessions').findOne({ requestId })
          if (doc && doc.session) session = doc.session
        }
      } catch (e) {}
    }

    if (!session) {
      return ctx.reply('Sender ID request was not found or has already been handled.')
    }

    forgetPendingSenderIdSession(requestId)

    session.step = 'sender_id_rejected'
    session.rejectedRequestId = requestId
    userSessions[session.userId] = session

    await ctx.reply('Rejected sender ID request. The customer has been notified.')

    return bot.telegram.sendMessage(
      session.chatId,
      `❌ Sender ID was not verified.

You can request a refund for the sender ID fee or try another custom sender ID.`,
      {
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: 'Request refund',
                callback_data: `request_refund_${requestId}`
              }
            ],
            [
              {
                text: 'Try another sender ID',
                callback_data: 'try_another_sender_id'
              }
            ]
          ]
        }
      }
    )
  })

  // --------------------------------------------------------------------------
  // WEB DASHBOARD SENDER ID TELEGRAM APPROVAL & REJECTION ACTIONS
  // --------------------------------------------------------------------------
  async function loadWebSenderIdTools() {
    const { connectDB, getMongoStatus, getMongoError } = require('../web/src/db')
    await connectDB()
    if (!getMongoStatus()) {
      // Without the shared database the bot only sees its own empty local file,
      // so every lookup would wrongly say "nothing found".
      const hasUri = Boolean(require('../web/src/db').getMongoUri())
      throw new Error(
        'the bot is not connected to the KebSEND database, so it cannot see website accounts or requests. ' +
        (hasUri
          ? `MongoDB error: ${getMongoError() || 'unknown'}.`
          : 'MONGODB_URI is not set on the bot service in Render. Copy it from the website service and redeploy the bot.')
      )
    }
    return {
      ...require('../web/src/services/senderIdRequests'),
      ...require('../web/src/services/telegramAlert'),
      ...require('../web/src/models')
    }
  }

  async function reviewWebSenderId(ctx, decision) {
    await answerCallback(ctx)
    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply(`Only the KebSEND admin can ${decision} sender IDs.`)
    }

    const requestId = ctx.match[1]
    const label = decision === 'approve' ? 'Approval' : 'Rejection'
    try {
      const { reviewSenderIdRequest, escapeTelegramHtml: e } = await loadWebSenderIdTools()
      const result = await reviewSenderIdRequest(requestId, decision)

      if (!result.ok && result.reason === 'not_found') {
        console.warn(`[Web Sender ID ${label}] Request not found for ID: ${requestId}`)
        return ctx.reply('⚠️ Sender ID request not found or expired.')
      }
      if (!result.ok && result.reason === 'already_reviewed') {
        return ctx.reply(`ℹ️ Sender ID "${result.request.senderId}" was already ${result.request.status}. Nothing changed.`)
      }

      const { request, user, sms } = result
      const userDisplay = user ? `${user.name} (${user.email})` : request.userId
      const smsLine = sms.ok
        ? `📲 SMS sent to ${e(sms.phone)}`
        : `⚠️ SMS not sent (${e(sms.reason === 'no_phone' ? 'no valid phone on account' : sms.reason)})`
      const approved = request.status === 'approved'

      const text = approved
        ? `✅ <b>Sender ID Approved</b>\n\n` +
          `• <b>Sender ID:</b> <code>${e(request.senderId)}</code>\n` +
          `• <b>Approved For:</b> ${e(userDisplay)}\n` +
          `• <b>Status:</b> Active\n` +
          `• <b>Approved At:</b> ${e(new Date().toLocaleString('en-GB', { timeZone: 'Africa/Accra' }))}\n` +
          `• ${smsLine}\n\n` +
          `<i>The user can now select "${e(request.senderId)}" on their Web Dashboard and REST API.</i>`
        : `❌ <b>Sender ID Rejected</b>\n\n` +
          `• <b>Sender ID:</b> <code>${e(request.senderId)}</code>\n` +
          `• <b>User:</b> ${e(userDisplay)}\n` +
          `• <b>Status:</b> Rejected\n` +
          `• <b>Rejected At:</b> ${e(new Date().toLocaleString('en-GB', { timeZone: 'Africa/Accra' }))}\n` +
          `• ${smsLine}`

      try {
        await ctx.editMessageText(text, { parse_mode: 'HTML' })
      } catch (editErr) {
        // e.g. the button was tapped on a /pendingsids copy; still confirm in chat.
        await ctx.reply(text, { parse_mode: 'HTML' })
      }
    } catch (err) {
      console.error(`[Web Sender ID ${label} Error]`, err)
      return ctx.reply(`Error during sender ID ${decision}: ${err.message}`)
    }
  }

  bot.action(/^approve_web_sid_(.+)$/, ctx => reviewWebSenderId(ctx, 'approve'))
  bot.action(/^reject_web_sid_(.+)$/, ctx => reviewWebSenderId(ctx, 'reject'))

  bot.action('create_custom_sender_id', async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const session = userSessions[userId]

    if (!session || session.step !== 'waiting_for_sender_choice') {
      return ctx.reply('Start again with /start to send a new bulk SMS.')
    }

    session.step = 'waiting_for_custom_sender_id'

    return ctx.reply(`
Custom sender IDs are free and can be used forever after admin approval.

Approval can take some time. You can come back later and check this chat for the approval update.

The free ${genericSenderId} sender ID has no sender ID fee.

Send the custom sender ID you want.

Rules:
- 1 to 11 characters
- Letters, numbers, spaces, and normal symbols only
- Cannot be only numbers
- Cannot start or end with a space
  `)
  })

  bot.action('try_another_sender_id', async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const session = userSessions[userId]

    if (!session) {
      return ctx.reply('Start again with /start to send a new bulk SMS.')
    }

    session.step = 'waiting_for_custom_sender_id'
    clearCustomSenderIdDetails(session)

    return ctx.reply(`
Send the custom sender ID you want.

Rules:
- 1 to 11 characters
- Letters, numbers, spaces, and normal symbols only
- Cannot be only numbers
- Cannot start or end with a space
  `)
  })

  bot.action('confirm_custom_sender_id', async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const session = userSessions[userId]

    if (!session || session.step !== 'confirming_custom_sender_id') {
      return ctx.reply('Start again with /start to send a new bulk SMS.')
    }

    session.senderIdType = 'custom'
    session.senderIdFee = customSenderIdFeeGHS
    session.senderVerificationStatus = 'fee_unpaid'

    return createSenderIdFeeCheckout(ctx, userId, session)
  })

  bot.action('cancel_custom_sender_id', async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const session = userSessions[userId]

    if (!session) return

    session.step = 'waiting_for_sender_choice'
    clearCustomSenderIdDetails(session)

    return ctx.reply(
      'Choose a sender ID option.',
      {
        reply_markup: {
          inline_keyboard: senderIdKeyboard(userId)
        }
      }
    )
  })

  bot.action(/^request_refund_(.+)$/, async (ctx) => {

    await answerCallback(ctx)

    const userId = ctx.from.id
    const requestId = ctx.match[1]
    const session = userSessions[userId]

    if (!session) {
      return ctx.reply('Session not found. Please start again with /start')
    }

    session.step = 'waiting_for_refund_momo_number'
    session.refundRequestId = requestId

    return ctx.reply(`
Please send your MoMo number for the refund.

Accepted formats:
233541234567
0541234567
+233541234567
    `)
  })

  bot.action(/^confirm_refund_(.+)$/, async (ctx) => {

    await answerCallback(ctx)

    if (!isDeveloperApprovalContext(ctx)) {
      return ctx.reply('Only the Textora admin can confirm refunds.')
    }

    const refundId = ctx.match[1]
    const session = userSessions[refundId]

    if (!session || !session.refundMomoNumber) {
      return ctx.reply('Refund request not found or already processed.')
    }

    await ctx.reply('Refund marked as completed. Customer has been notified.')

    await bot.telegram.sendMessage(
      session.chatId,
      `✅ Your refund has been processed.

Amount: ₵${customSenderIdFeeGHS.toFixed(2)}
MoMo number: ${session.refundMomoNumber}

Thank you for using Textora SMS.`
    )

    delete session.refundMomoNumber
    delete session.refundRequestId
    session.step = 'waiting_for_sender_choice'
  })

  bot.on('text', async (ctx) => {

    const userId = ctx.from.id
    const session =
      userSessions[userId]

    if (!session) return

    if (session.step === 'waiting_for_broadcast_content') {
      if (ctx.message.text.toLowerCase() === 'cancel') {
        delete userSessions[userId]
        return ctx.reply('Broadcast cancelled.')
      }

      session.broadcastType = 'text'
      session.broadcastText = ctx.message.text
      session.step = 'confirming_broadcast'

      return ctx.reply(
        `📝 *Broadcast Preview (Text)*\n\n` +
        `*Message:*\n${session.broadcastText}\n\n` +
        `Do you want to send this broadcast to all users?`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Yes, Send', callback_data: 'confirm_send_broadcast' },
                { text: '❌ Cancel', callback_data: 'cancel_broadcast' }
              ]
            ]
          }
        }
      )
    }

    if (session.step === 'waiting_for_contacts') {

      return acceptContacts(
        ctx,
        session,
        validateContactsFromText(ctx.message.text)
      )
    }

    if (session.step === 'waiting_for_message') {

      session.message = ctx.message.text
      session.smsUnits =
        calculateSMSUnits(session.message)
      session.step =
        'waiting_for_sender_choice'

      return ctx.reply(`
📊 SMS READY

👥 Contacts:
${session.contacts.length}

📨 SMS Units:
${session.smsUnits}

Choose your sender ID:

Free:
${genericSenderId}

Custom:
Free, usable forever after admin approval.

Previously verified custom IDs show as extra free options.
    `,
        {
          reply_markup: {
            inline_keyboard: senderIdKeyboard(userId)
          }
        }
      )
    }

    if (session.step === 'waiting_for_custom_sender_id') {

      const validation =
        validateSenderId(ctx.message.text)

      if (!validation.valid) {
        return ctx.reply(`
❌ ${validation.message}

Send another sender ID or choose the free ${genericSenderId} option from /start.
      `)
      }

      session.senderId = validation.value

      if (getVerifiedSenderIds(userId).includes(session.senderId)) {
        session.senderIdType = 'verified_custom'
        session.senderIdFee = 0
        session.senderVerificationStatus = 'verified'
        return createCheckout(ctx, userId, session)
      }

      session.step = 'waiting_for_sender_id_contact_number'

      return ctx.reply(`
Sender ID received:
${session.senderId}

Now send the phone number Textora should contact about this sender ID request.

Accepted formats:
233541234567
0541234567
+233541234567
      `)
    }

    if (session.step === 'waiting_for_sender_id_contact_number') {

      const contactResult =
        validateContactsFromText(ctx.message.text)

      if (contactResult.contacts.length !== 1 || contactResult.totalCandidates !== 1) {
        return ctx.reply(`
❌ Send one valid Ghana phone number for this sender ID request.

Accepted formats:
233541234567
0541234567
+233541234567
        `)
      }

      session.senderIdContactNumber =
        contactResult.contacts[0]

      session.step =
        'waiting_for_sender_id_use_case'

      return ctx.reply(`
Phone number received:
${session.senderIdContactNumber}

Now type the kind of messages you will use this sender ID to send.

Example:
Promotions, payment reminders, school announcements, church updates, delivery alerts, OTP/verification messages.
      `)
    }

    if (session.step === 'waiting_for_sender_id_use_case') {

      const useCase =
        ctx.message.text.trim()

      if (useCase.length < 5) {
        return ctx.reply('Please describe the message type/use case in a little more detail.')
      }

      session.senderIdUseCase =
        useCase

      session.step =
        'confirming_custom_sender_id'

      return ctx.reply(`
Please confirm this custom sender ID request.

Sender ID:
${session.senderId}

Contact number:
${session.senderIdContactNumber}

Message type/use case:
${session.senderIdUseCase}

Fee:
Free

Tap Confirm to send it to the KebSEND admin for approval.

Approval can take some time. You can come back later and check this chat for the approval update.
    `,
        {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: 'Pay sender ID fee',
                  callback_data: 'confirm_custom_sender_id'
                }
              ],
              [
                {
                  text: 'Cancel',
                  callback_data: 'cancel_custom_sender_id'
                }
              ]
            ]
          }
        }
      )
    }

    if (session.step === 'waiting_for_refund_momo_number') {

      const contactResult =
        validateContactsFromText(ctx.message.text)

      if (contactResult.contacts.length !== 1 || contactResult.totalCandidates !== 1) {
        return ctx.reply(`
❌ Send one valid Ghana MoMo number for the refund.

Accepted formats:
233541234567
0541234567
+233541234567
        `)
      }

      session.refundMomoNumber = contactResult.contacts[0]
      session.step = 'waiting_for_refund_confirmation'

      await ctx.reply(`
✅ Refund request received.

MoMo number: ${session.refundMomoNumber}
Amount: ₵${customSenderIdFeeGHS.toFixed(2)}

You will receive your refund soon.
      `)

      const refundId = session.refundRequestId || `${userId}_${Date.now()}`
      userSessions[refundId] = session

      return bot.telegram.sendMessage(
        process.env.DEVELOPER_CHAT_ID,
        `REFUND REQUEST

Customer chat: ${session.chatId}
Telegram user: ${userId}
MoMo number: ${session.refundMomoNumber}
Amount: ₵${customSenderIdFeeGHS.toFixed(2)}

After refunding, tap the button below.`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                {
                  text: 'Refunded',
                  callback_data: `confirm_refund_${refundId}`
                }
              ]
            ]
          }
        }
      )
    }

    if (session.step === 'waiting_for_sender_choice') {
      return ctx.reply('Choose a sender ID option using the buttons above.')
    }

    if (session.step === 'waiting_for_sender_id_contact_number') {
      return ctx.reply('Send one valid Ghana phone number for this sender ID request.')
    }

    if (session.step === 'waiting_for_sender_id_use_case') {
      return ctx.reply('Type the kind of messages you will use this sender ID to send.')
    }

    if (session.step === 'confirming_custom_sender_id') {
      return ctx.reply('Use the confirmation buttons above to pay the sender ID fee or cancel.')
    }

    if (session.step === 'waiting_for_sender_verification') {
      return ctx.reply('Your custom sender ID is still pending manual Textora verification. This can take some time. Textora will continue here when it is approved, so you can come back and check later.')
    }

    if (session.step === 'waiting_for_sender_id_fee_payment') {
      return ctx.reply('Open the Paystack checkout link above to pay the one-time sender ID fee.')
    }

    if (session.step === 'waiting_for_payment') {
      return ctx.reply('Open the Paystack checkout link above to complete payment.')
    }

    if (session.step === 'waiting_for_refund_confirmation') {
      return ctx.reply('Your refund request has been submitted. You will be notified when it is processed.')
    }
  })

  bot.on('document', async (ctx) => {

    const userId = ctx.from.id
    const session =
      userSessions[userId]

    if (!session || session.step !== 'waiting_for_contacts') {
      return
    }

    const document =
      ctx.message.document

    try {

      await ctx.reply('⏳ Reading contact file...')

      const buffer =
        await downloadTelegramFile(ctx, document.file_id, axios)

      const contactResult =
        extractContactsFromFile(document.file_name, buffer)

      return acceptContacts(ctx, session, contactResult)

    } catch (err) {

      console.log(
        'CONTACT FILE ERROR:',
        err.response?.data || err.message
      )

      return ctx.reply(
        'Could not read that contact file.\n\n' +
        (err.message || 'Upload a .xlsx, .csv, .tsv, or .txt file.')
      )
    }
  })

  bot.on('photo', async (ctx) => {
    const userId = ctx.from.id
    const session = userSessions[userId]
    if (!session) return

    if (session.step === 'waiting_for_broadcast_content') {
      const photo = ctx.message.photo[ctx.message.photo.length - 1]
      session.broadcastType = 'photo'
      session.broadcastPhotoId = photo.file_id
      session.broadcastCaption = ctx.message.caption || ''
      session.step = 'confirming_broadcast'

      return ctx.reply(
        `📸 *Broadcast Preview (Image)*\n\n` +
        (session.broadcastCaption ? `*Caption:*\n${session.broadcastCaption}\n\n` : '') +
        `Do you want to send this broadcast to all users?`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Yes, Send', callback_data: 'confirm_send_broadcast' },
                { text: '❌ Cancel', callback_data: 'cancel_broadcast' }
              ]
            ]
          }
        }
      )
    }
  })

  bot.catch((err, ctx) => {

    console.log(
      'BOT UPDATE ERROR:',
      {
        updateId: ctx.update?.update_id,
        error: err.response?.description || err.message
      }
    )
  })
}

module.exports = {
  registerBotHandlers
}
