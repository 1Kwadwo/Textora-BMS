// Collections for SMS contact groups, scheduled sends and birthday/anniversary
// automations. Same store as KebSEND Email: MongoDB when connected (collections
// named sms_*), otherwise the local JSON file store.
const { collection } = require('../email/store')

const db = {
  groups: collection('smsGroups', 'sgrp', { mongoName: 'sms_groups' }),
  contacts: collection('smsContacts', 'sct', { mongoName: 'sms_contacts' }),
  schedules: collection('smsSchedules', 'ssch', { mongoName: 'sms_schedules' }),
  automations: collection('smsAutomations', 'saut', { mongoName: 'sms_automations' }),
  // One row per occasion message sent (user + kind + phone + year), so a
  // birthday is never wished twice in the same year.
  occasionSends: collection('smsOccasionSends', 'socc', { mongoName: 'sms_occasion_sends' })
}

async function ensureIndexes() {
  await db.groups.ensureIndexes([[{ userId: 1, createdAt: -1 }]])
  await db.contacts.ensureIndexes([
    [{ groupId: 1, phone: 1 }, { unique: true }],
    [{ userId: 1, birthday: 1 }],
    [{ userId: 1, anniversary: 1 }]
  ])
  await db.schedules.ensureIndexes([[{ status: 1, nextRunAt: 1 }], [{ userId: 1, createdAt: -1 }]])
  await db.automations.ensureIndexes([[{ userId: 1, kind: 1 }, { unique: true }], [{ enabled: 1, nextCheckAt: 1 }]])
  await db.occasionSends.ensureIndexes([[{ userId: 1, kind: 1, phone: 1, year: 1 }, { unique: true }]])
}

module.exports = { db, ensureIndexes }
