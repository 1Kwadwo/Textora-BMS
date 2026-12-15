// Dashboard routes for contact groups, scheduled sends and birthday /
// anniversary wishes. All need a signed-in user (JWT) and only ever touch
// that user's own data.
const contacts = require('./contacts')
const scheduler = require('./scheduler')

async function handleSmsRoutes(req, res, { urlPath, urlObj, json, authenticateUser, parseBody }) {
  if (!urlPath.startsWith('/api/dashboard/groups') && !urlPath.startsWith('/api/dashboard/schedules') && !urlPath.startsWith('/api/dashboard/automations')) return false
  const user = await authenticateUser()
  if (!user) { json(401, { ok: false, message: 'Unauthorized' }); return true }
  const m = req.method
  const parts = urlPath.split('/').slice(3) // ['groups', id, 'contacts', cid]
  const body = async () => {
    try { return await parseBody() } catch (e) { throw new contacts.ContactError(400, 'Invalid JSON body') }
  }

  try {
    if (parts[0] === 'groups') {
      const [, gid, sub, cid] = parts
      if (!gid) {
        if (m === 'GET') return json(200, { ok: true, groups: await contacts.listGroups(user) }), true
        if (m === 'POST') return json(201, { ok: true, group: await contacts.createGroup(user, await body()) }), true
      } else if (!sub) {
        if (m === 'GET') return json(200, { ok: true, ...(await contacts.listContacts(user, gid, { q: urlObj.searchParams.get('q'), limit: urlObj.searchParams.get('limit'), skip: urlObj.searchParams.get('skip') })) }), true
        if (m === 'PATCH' || m === 'PUT') return json(200, { ok: true, group: await contacts.renameGroup(user, gid, await body()) }), true
        if (m === 'DELETE') return json(200, { ok: true, ...(await contacts.deleteGroup(user, gid)) }), true
      } else if (sub === 'contacts') {
        if (!cid && m === 'POST') return json(200, { ok: true, ...(await contacts.addContacts(user, gid, await body())) }), true
        if (cid && (m === 'PATCH' || m === 'PUT')) return json(200, { ok: true, contact: await contacts.updateContact(user, gid, cid, await body()) }), true
        if (cid && m === 'DELETE') return json(200, { ok: true, ...(await contacts.deleteContact(user, gid, cid)) }), true
      }
    } else if (parts[0] === 'schedules') {
      const id = parts[1]
      if (!id && m === 'GET') return json(200, { ok: true, schedules: await scheduler.listSchedules(user) }), true
      if (!id && m === 'POST') return json(201, { ok: true, ...(await scheduler.createSchedule(user, await body())) }), true
      if (id && (m === 'DELETE' || (m === 'POST' && parts[2] === 'cancel'))) return json(200, { ok: true, ...(await scheduler.cancelSchedule(user, id)) }), true
    } else if (parts[0] === 'automations') {
      const kind = parts[1]
      if (!kind && m === 'GET') return json(200, { ok: true, ...(await scheduler.getAutomations(user)) }), true
      if (kind && (m === 'PUT' || m === 'POST')) return json(200, { ok: true, automation: await scheduler.saveAutomation(user, kind, await body()) }), true
    }
    json(404, { ok: false, message: 'Not found' })
  } catch (err) {
    if (err instanceof contacts.ContactError) json(err.status, { ok: false, message: err.message })
    else {
      console.error('[SMS routes]', urlPath, err)
      json(500, { ok: false, message: 'Something went wrong. Please try again.' })
    }
  }
  return true
}

module.exports = { handleSmsRoutes }
