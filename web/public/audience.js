/* ==========================================================================
   KebSEND: contact groups, scheduled messages, birthday & anniversary wishes
   Uses the globals from app.js: currentAuthToken, currentUser, loadDashboardData.
   All times are Ghana time (GMT, UTC+0).
   ========================================================================== */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const token = () => (typeof currentAuthToken !== 'undefined' ? currentAuthToken : null);
  const user = () => (typeof currentUser !== 'undefined' ? currentUser : null);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const REPEAT_LABEL = { none: 'Once', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' };

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${token()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* empty */ }
    if (!res.ok || data.ok === false) {
      const err = new Error(data.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function ghanaTime(iso, opts) {
    if (!iso) return '–';
    return new Date(iso).toLocaleString('en-GB', Object.assign({ timeZone: 'Africa/Accra', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }, opts || {}));
  }
  function dayLabel(md, year) {
    if (!md) return '';
    const [m, d] = md.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]}${year ? ' ' + year : ''}`;
  }
  function initials(name, phone) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return String(phone || '').slice(-2);
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }
  function prettyPhone(p) {
    const s = String(p || '');
    return /^233\d{9}$/.test(s) ? `0${s.slice(3, 5)} ${s.slice(5, 8)} ${s.slice(8)}` : (s.length > 9 ? '+' + s : s);
  }
  function personalize(message, name) {
    const full = String(name || '').trim();
    const first = full.split(/\s+/)[0] || '';
    return String(message)
      .replace(/\{\s*(name|first_?name)\s*\}/gi, (_, k) => (k.toLowerCase() === 'name' ? full : first))
      .replace(/[ \t]+([,.!?;:])/g, '$1').replace(/[,;:]+([.!?])/g, '$1').replace(/^[,;:][ \t]*/gm, '')
      .replace(/[ \t]{2,}/g, ' ').trim();
  }
  function setMsg(el, text, kind) {
    if (!el) return;
    el.textContent = text || '';
    el.className = (el.className.match(/\b(occ-last|mt-\S+)\b/g) || []).join(' ') + ' text-[12.5px] ' +
      (kind === 'error' ? 'font-medium text-red-600 dark:text-red-400' : kind === 'ok' ? 'font-medium text-teal-700 dark:text-teal-300' : 'text-ink dark:text-slate-400');
  }
  // Inserts a {token} at the cursor of the nearest textarea.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.ks-token');
    if (!b) return;
    const scope = b.closest('.occasion-card') || b.closest('.dash-workspace-tab');
    const ta = scope && scope.querySelector('textarea.occ-message, #dash-sms-message');
    if (!ta) return;
    const t = b.getAttribute('data-token');
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + t + ta.value.slice(end);
    ta.focus();
    ta.setSelectionRange(start + t.length, start + t.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });

  /* ------------------------------------------------------------------------
     Groups (shared by the composer, the Contacts tab and the birthday forms)
     ------------------------------------------------------------------------ */
  let groups = [];
  let groupsLoaded = false;
  const composerSel = new Set();
  let when = 'now';

  async function loadGroups() {
    if (!token()) return groups;
    try {
      groups = (await api('GET', '/api/dashboard/groups')).groups || [];
      groupsLoaded = true;
    } catch (e) {
      console.warn('[groups]', e.message);
    }
    for (const id of [...composerSel]) if (!groups.some(g => g.id === id)) composerSel.delete(id);
    renderGroupList();
    renderComposerGroups();
    renderOccasionGroups();
    return groups;
  }

  function groupLine(g) {
    const bits = [`${g.count.toLocaleString()} ${g.count === 1 ? 'person' : 'people'}`];
    if (g.birthdays) bits.push(`${g.birthdays.toLocaleString()} birthday${g.birthdays === 1 ? '' : 's'}`);
    if (g.anniversaries) bits.push(`${g.anniversaries.toLocaleString()} anniversar${g.anniversaries === 1 ? 'y' : 'ies'}`);
    return bits.join(' · ');
  }

  function renderComposerGroups() {
    const box = $('composer-groups');
    if (!box) return;
    if (!groups.length) {
      box.innerHTML = `<div class="px-3.5 py-3 text-sm text-ink dark:text-slate-400">No groups yet. Save a list once under <button type="button" class="ks-go-tab font-semibold text-navy-900 underline dark:text-white" data-go-tab="dash-contacts">Contacts &amp; groups</button>, then tick it here.</div>`;
    } else {
      box.innerHTML = groups.map(g => `
        <label class="ks-check-row">
          <input type="checkbox" value="${esc(g.id)}" ${composerSel.has(g.id) ? 'checked' : ''} ${g.count ? '' : 'disabled'}>
          <span class="min-w-0 flex-1 truncate font-medium">${esc(g.name)}</span>
          <span class="shrink-0 text-[12.5px] tabular-nums text-ink dark:text-slate-400">${g.count.toLocaleString()}</span>
        </label>`).join('');
    }
    document.dispatchEvent(new Event('kebsend:composer'));
  }
  document.addEventListener('change', (e) => {
    const cb = e.target.closest('#composer-groups input[type=checkbox]');
    if (!cb) return;
    if (cb.checked) composerSel.add(cb.value); else composerSel.delete(cb.value);
    document.dispatchEvent(new Event('kebsend:composer'));
  });

  /* ------------------------------------------------------------------------
     Composer: send now or schedule
     ------------------------------------------------------------------------ */
  function nextHourGhana() {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setUTCMinutes(0, 0, 0);
    return d.toISOString().slice(0, 16);
  }
  function setWhen(mode) {
    when = mode === 'later' ? 'later' : 'now';
    document.querySelectorAll('#composer-when button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.when === when)));
    const fields = $('composer-schedule-fields');
    if (fields) fields.classList.toggle('hidden', when !== 'later');
    const at = $('composer-send-at');
    if (at) {
      at.min = new Date().toISOString().slice(0, 16);
      if (when === 'later' && !at.value) at.value = nextHourGhana();
    }
    const btn = $('btn-dash-send-sms');
    if (btn && !btn.disabled) btn.textContent = when === 'later' ? 'Schedule message' : 'Send messages';
    document.dispatchEvent(new Event('kebsend:composer'));
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('#composer-when button');
    if (b) setWhen(b.dataset.when);
  });

  async function scheduleFromComposer({ to, groupIds, message, senderId, button, output }) {
    const sendAt = ($('composer-send-at') || {}).value;
    const repeat = ($('composer-repeat') || {}).value || 'none';
    if (!sendAt) { alert('Pick the date and time to send.'); return false; }
    const label = ghanaTime(sendAt + ':00Z');
    const who = [];
    if (groupIds.length) who.push(groupIds.map(id => (groups.find(g => g.id === id) || {}).name).filter(Boolean).join(', '));
    if (to) who.push(`${to.split(',').length} other number${to.split(',').length === 1 ? '' : 's'}`);
    if (!confirm(`Schedule this message to ${who.join(' + ')}\n${label} (Ghana time)${repeat !== 'none' ? `, ${REPEAT_LABEL[repeat].toLowerCase()}` : ''}?\n\nCredits are taken when it sends.`)) return false;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = 'Scheduling...';
    try {
      const data = await api('POST', '/api/dashboard/schedules', { to, groupIds, message, senderId, sendAt, repeat });
      const s = data.schedule;
      if (output) output.textContent = JSON.stringify({ ok: true, message: `Scheduled for ${ghanaTime(s.nextRunAt)} (Ghana time).`, repeat: REPEAT_LABEL[s.repeat], recipients_now: s.estimate.recipients, credits_each_send: s.estimate.units, ...(data.short > 0 ? { note: `Your balance is ${data.balance} credits. Top up before it sends.` } : {}) }, null, 2);
      loadSchedules();
      return true;
    } catch (err) {
      if (output) output.textContent = JSON.stringify({ ok: false, message: err.message }, null, 2);
      alert(err.message);
      return false;
    } finally {
      button.disabled = false;
      button.textContent = original === 'Scheduling...' ? 'Schedule message' : original;
    }
  }

  function openComposer(groupId, mode) {
    composerSel.clear();
    if (groupId) composerSel.add(groupId);
    renderComposerGroups();
    setWhen(mode);
    window.switchDashTab && window.switchDashTab('dash-sms-composer');
    const m = $('dash-sms-message');
    if (m) setTimeout(() => m.focus(), 250);
  }

  /* ------------------------------------------------------------------------
     Contacts & groups tab
     ------------------------------------------------------------------------ */
  let currentGroupId = null;
  let contactsSkip = 0;
  let contactsQuery = '';

  function renderGroupList() {
    const list = $('groups-list');
    if (!list) return;
    if (!groups.length) {
      list.innerHTML = '<div class="px-4 py-6 text-sm text-ink dark:text-slate-400">No groups yet. Name your first one above.</div>';
    } else {
      list.innerHTML = groups.map(g => `
        <button type="button" class="ks-group-row ${g.id === currentGroupId ? 'active' : ''}" data-group="${esc(g.id)}">
          <span class="ks-avatar">${esc(initials(g.name))}</span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-[14px] font-semibold text-navy-900 dark:text-white">${esc(g.name)}</span>
            <span class="block truncate text-[12.5px] text-ink dark:text-slate-400">${esc(groupLine(g))}</span>
          </span>
        </button>`).join('');
    }
    const has = !!groups.find(g => g.id === currentGroupId);
    $('group-empty') && $('group-empty').classList.toggle('hidden', has);
    $('group-panel') && $('group-panel').classList.toggle('hidden', !has);
    if (has) renderGroupHeader();
  }

  function renderGroupHeader() {
    const g = groups.find(x => x.id === currentGroupId);
    if (!g) return;
    $('group-name').textContent = g.name;
    $('group-meta').textContent = groupLine(g);
  }

  function selectGroup(id) {
    currentGroupId = id;
    contactsSkip = 0;
    contactsQuery = '';
    const search = $('contacts-search');
    if (search) search.value = '';
    renderGroupList();
    loadContacts(false);
  }

  async function loadContacts(append) {
    if (!currentGroupId) return;
    const body = $('contacts-table');
    if (!append) { contactsSkip = 0; body.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-ink dark:text-slate-400">Loading…</td></tr>'; }
    try {
      const q = encodeURIComponent(contactsQuery);
      const data = await api('GET', `/api/dashboard/groups/${encodeURIComponent(currentGroupId)}?limit=100&skip=${contactsSkip}&q=${q}`);
      const rows = data.contacts.map(c => `
        <tr>
          <td><div class="flex items-center gap-2.5"><span class="ks-avatar !h-7 !w-7 !text-[11px]">${esc(initials(c.name, c.phone))}</span><span class="font-medium">${c.name ? esc(c.name) : '<span class="text-ink dark:text-slate-500">No name</span>'}</span></div></td>
          <td class="whitespace-nowrap font-mono text-[12.5px]">${esc(prettyPhone(c.phone))}</td>
          <td class="whitespace-nowrap">${c.birthday ? esc(dayLabel(c.birthday, c.birthYear)) : '<span class="text-ink dark:text-slate-500">–</span>'}</td>
          <td class="whitespace-nowrap">${c.anniversary ? esc(dayLabel(c.anniversary, c.anniversaryYear)) : '<span class="text-ink dark:text-slate-500">–</span>'}</td>
          <td class="text-right"><button type="button" class="btn-contact-del rounded-md px-2 py-1 text-[12.5px] font-semibold text-ink hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" data-id="${esc(c.id)}" aria-label="Remove ${esc(c.name || c.phone)}">Remove</button></td>
        </tr>`).join('');
      if (!append) body.innerHTML = rows || `<tr><td colspan="5" class="py-8 text-center text-ink dark:text-slate-400">${contactsQuery ? 'Nobody matches that search.' : 'No one in this group yet. Import a CSV or add people on the right.'}</td></tr>`;
      else body.insertAdjacentHTML('beforeend', rows);
      contactsSkip += data.contacts.length;
      $('contacts-count').textContent = `(${data.total.toLocaleString()})`;
      $('contacts-more').classList.toggle('hidden', contactsSkip >= data.total);
    } catch (e) {
      body.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-red-600">${esc(e.message)}</td></tr>`;
    }
  }

  async function importCsv(text) {
    const out = $('import-result');
    if (!currentGroupId) return;
    if (!text.trim()) { setMsg(out, 'Paste some contacts or upload a CSV first.', 'error'); return; }
    setMsg(out, 'Importing…');
    const btn = $('btn-import');
    btn.disabled = true;
    try {
      const r = await api('POST', `/api/dashboard/groups/${encodeURIComponent(currentGroupId)}/contacts`, { csv: text });
      const bits = [`Added ${r.added.toLocaleString()}`];
      if (r.updated) bits.push(`updated ${r.updated.toLocaleString()}`);
      if (r.unchanged) bits.push(`${r.unchanged.toLocaleString()} already there`);
      let msg = bits.join(', ') + '.';
      if (r.invalidCount) msg += ` Skipped ${r.invalidCount}: ${r.invalid.slice(0, 2).map(x => `line ${x.line} (${x.reason})`).join('; ')}${r.invalidCount > 2 ? '…' : ''}`;
      setMsg(out, msg, r.added || r.updated ? 'ok' : (r.invalidCount ? 'error' : null));
      $('import-text').value = '';
      await loadGroups();
      loadContacts(false);
    } catch (e) {
      setMsg(out, e.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  function wireContactsTab() {
    const form = $('form-new-group');
    if (!form) return;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('new-group-name');
      const err = $('new-group-error');
      err.classList.add('hidden');
      try {
        const { group } = await api('POST', '/api/dashboard/groups', { name: input.value });
        input.value = '';
        currentGroupId = group.id;
        await loadGroups();
        selectGroup(group.id);
        $('import-text') && $('import-text').focus();
      } catch (ex) {
        err.textContent = ex.message;
        err.classList.remove('hidden');
      }
    });
    $('groups-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-group]');
      if (b) selectGroup(b.getAttribute('data-group'));
    });
    $('btn-group-send').addEventListener('click', () => openComposer(currentGroupId, 'now'));
    $('btn-group-schedule').addEventListener('click', () => openComposer(currentGroupId, 'later'));
    $('btn-group-rename').addEventListener('click', async () => {
      const g = groups.find(x => x.id === currentGroupId);
      const name = prompt('New name for this group', g ? g.name : '');
      if (!name || !g || name.trim() === g.name) return;
      try { await api('PATCH', `/api/dashboard/groups/${encodeURIComponent(g.id)}`, { name }); await loadGroups(); } catch (e) { alert(e.message); }
    });
    $('btn-group-delete').addEventListener('click', async () => {
      const g = groups.find(x => x.id === currentGroupId);
      if (!g || !confirm(`Delete "${g.name}" and its ${g.count} contacts? Scheduled messages to this group will have no one to send to.`)) return;
      try {
        await api('DELETE', `/api/dashboard/groups/${encodeURIComponent(g.id)}`);
        currentGroupId = null;
        await loadGroups();
        if (groups[0]) selectGroup(groups[0].id);
      } catch (e) { alert(e.message); }
    });
    $('btn-group-export').addEventListener('click', async () => {
      const g = groups.find(x => x.id === currentGroupId);
      if (!g) return;
      const all = [];
      for (let skip = 0; skip < 60000; skip += 500) {
        const d = await api('GET', `/api/dashboard/groups/${encodeURIComponent(g.id)}?limit=500&skip=${skip}`);
        all.push(...d.contacts);
        if (all.length >= d.total || !d.contacts.length) break;
      }
      const q = v => `"${String(v || '').replace(/"/g, '""')}"`;
      const fmt = (md, y) => (md ? `${md.slice(3)}/${md.slice(0, 2)}${y ? '/' + y : ''}` : '');
      const csv = 'Name,Phone,Birthday,Anniversary\n' + all.map(c => [q(c.name), '0' + String(c.phone).slice(3), fmt(c.birthday, c.birthYear), fmt(c.anniversary, c.anniversaryYear)].join(',')).join('\n');
      download(`${g.name.replace(/[^\w-]+/g, '_')}.csv`, csv);
    });
    $('btn-contacts-sample').addEventListener('click', (e) => {
      e.preventDefault();
      download('kebsend_group_sample.csv', 'Name,Phone,Birthday,Anniversary\nKofi Mensah,0244123456,25/12/1990,\nAma Serwaa,0501234567,14/03,20/08/2016\nYaw Boateng,0277889900,,\n');
    });
    const drop = $('import-dropzone');
    const file = $('import-file');
    drop.addEventListener('click', () => file.click());
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('border-ember-400'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('border-ember-400'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('border-ember-400'); if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); });
    file.addEventListener('change', () => { if (file.files[0]) readFile(file.files[0]); file.value = ''; });
    function readFile(f) {
      if (/\.xlsx?$/i.test(f.name)) { setMsg($('import-result'), 'Save the sheet as CSV first (File > Save As > CSV), then upload that.', 'error'); return; }
      const r = new FileReader();
      r.onload = () => importCsv(String(r.result || ''));
      r.readAsText(f);
    }
    $('btn-import').addEventListener('click', () => importCsv($('import-text').value));
    $('form-add-contact').addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('add-c-result');
      try {
        const r = await api('POST', `/api/dashboard/groups/${encodeURIComponent(currentGroupId)}/contacts`, { contact: { name: $('add-c-name').value, phone: $('add-c-phone').value, birthday: $('add-c-bday').value, anniversary: $('add-c-anniv').value } });
        setMsg(out, r.added ? 'Added.' : (r.updated ? 'Already in the group, details updated.' : 'Already in the group.'), 'ok');
        ['add-c-name', 'add-c-phone', 'add-c-bday', 'add-c-anniv'].forEach(id => { $(id).value = ''; });
        $('add-c-name').focus();
        await loadGroups();
        loadContacts(false);
      } catch (ex) { setMsg(out, ex.message, 'error'); }
    });
    let t = null;
    $('contacts-search').addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => { contactsQuery = e.target.value; loadContacts(false); }, 250);
    });
    $('btn-contacts-more').addEventListener('click', () => loadContacts(true));
    $('contacts-table').addEventListener('click', async (e) => {
      const b = e.target.closest('.btn-contact-del');
      if (!b) return;
      b.disabled = true;
      try {
        await api('DELETE', `/api/dashboard/groups/${encodeURIComponent(currentGroupId)}/contacts/${encodeURIComponent(b.dataset.id)}`);
        b.closest('tr').remove();
        await loadGroups();
      } catch (ex) { alert(ex.message); b.disabled = false; }
    });
  }

  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ------------------------------------------------------------------------
     Scheduled tab
     ------------------------------------------------------------------------ */
  let schedules = [];

  async function loadSchedules() {
    if (!token()) return;
    try { schedules = (await api('GET', '/api/dashboard/schedules')).schedules || []; } catch (e) { console.warn('[schedules]', e.message); return; }
    renderSchedules();
  }

  function statusPill(s) {
    const map = { scheduled: ['ks-pill-wait', 'Scheduled'], sending: ['ks-pill-wait', 'Sending'], sent: ['ks-pill-ok', 'Sent'], failed: ['ks-pill-bad', 'Not sent'], cancelled: ['ks-pill-muted', 'Cancelled'] };
    const [cls, label] = map[s.status] || ['ks-pill-muted', s.status];
    return `<span class="${cls}">${label}</span>`;
  }

  function renderSchedules() {
    const active = schedules.filter(s => s.status === 'scheduled' || s.status === 'sending');
    const badge = $('side-scheduled-count');
    if (badge) { badge.textContent = active.length; badge.classList.toggle('hidden', !active.length); }
    const body = $('schedules-table');
    if (!body) return;

    // KPIs
    $('sch-kpi-active').textContent = active.length.toLocaleString();
    const next = active.map(s => s.nextRunAt).filter(Boolean).sort()[0];
    $('sch-kpi-next').textContent = next ? ghanaTime(next) : 'Nothing yet';
    const horizon = Date.now() + 7 * 86400000;
    let units = 0;
    for (const s of active) {
      if (!s.nextRunAt || !s.estimate) continue;
      let t = new Date(s.nextRunAt).getTime();
      const step = { daily: 86400000, weekly: 7 * 86400000 }[s.repeat];
      while (t <= horizon) { units += s.estimate.units; if (!step) break; t += step; }
    }
    $('sch-kpi-units').textContent = units ? Math.ceil(units).toLocaleString() : '0';
    const bal = Number((user() || {}).balance || 0);
    $('sch-kpi-balance').textContent = bal.toLocaleString('en-US', { maximumFractionDigits: 2 });
    const balSub = $('sch-kpi-balance-sub');
    balSub.innerHTML = units > bal ? `<span class="font-semibold text-ember-700 dark:text-ember-300">Top up ${Math.ceil(units - bal).toLocaleString()} credits this week</span>` : 'Credits';

    if (!schedules.length) {
      body.innerHTML = `<tr><td colspan="7" class="py-10 text-center"><div class="font-semibold text-navy-900 dark:text-white">No scheduled messages</div><div class="mt-1 text-[13px] text-ink dark:text-slate-400">Write a message, pick "Schedule for later", and KebSEND sends it at that time. Make it repeat every week for things like Friday reminders.</div></td></tr>`;
      return;
    }
    body.innerHTML = schedules.map(s => {
      const to = [
        ...s.groups.map(g => g.name ? esc(g.name) : '<span class="text-ink">Deleted group</span>'),
        ...(s.numbers ? [`${s.numbers} number${s.numbers === 1 ? '' : 's'}`] : [])
      ].join(', ');
      const last = s.lastRun
        ? (s.lastRun.ok
          ? `<div class="mt-1 text-[12px] text-ink dark:text-slate-400">Last sent ${esc(ghanaTime(s.lastRun.at, { weekday: undefined }))} to ${s.lastRun.recipients}</div>`
          : `<div class="mt-1 max-w-[220px] text-[12px] text-red-600 dark:text-red-400">${esc(s.lastRun.error || 'Not sent')}</div>`)
        : '';
      const live = s.status === 'scheduled';
      return `<tr>
        <td class="whitespace-nowrap ${live ? 'font-semibold' : 'text-ink dark:text-slate-400'}">${live ? esc(ghanaTime(s.nextRunAt)) : esc(ghanaTime(s.lastRun ? s.lastRun.at : s.sendAt))}</td>
        <td class="max-w-[180px]"><div class="truncate">${to || '–'}</div><div class="font-mono text-[11.5px] text-ink dark:text-slate-500">${esc(s.senderId)}</div></td>
        <td class="max-w-[280px]"><div class="truncate">${esc(s.message)}</div></td>
        <td class="whitespace-nowrap">${REPEAT_LABEL[s.repeat] || s.repeat}</td>
        <td class="text-right tabular-nums">${s.estimate ? '~' + Number(s.estimate.units).toLocaleString() : '–'}</td>
        <td>${statusPill(s)}${last}</td>
        <td class="text-right">${live ? `<button type="button" class="btn-sch-cancel rounded-md px-2 py-1 text-[12.5px] font-semibold text-ink hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-500/10" data-id="${esc(s.id)}">Cancel</button>` : ''}</td>
      </tr>`;
    }).join('');
  }

  function wireScheduledTab() {
    const body = $('schedules-table');
    if (!body) return;
    body.addEventListener('click', async (e) => {
      const b = e.target.closest('.btn-sch-cancel');
      if (!b || !confirm('Cancel this scheduled message? It will not be sent.')) return;
      b.disabled = true;
      try { await api('DELETE', `/api/dashboard/schedules/${encodeURIComponent(b.dataset.id)}`); } catch (ex) { alert(ex.message); }
      loadSchedules();
    });
    $('btn-new-schedule').addEventListener('click', () => openComposer(null, 'later'));
  }

  /* ------------------------------------------------------------------------
     Birthdays & anniversaries tab
     ------------------------------------------------------------------------ */
  let occasions = null;

  function renderOccasionGroups() {
    document.querySelectorAll('.occasion-card').forEach(card => {
      const box = card.querySelector('.occ-groups');
      const kind = card.dataset.kind;
      const chosen = new Set(occasions && occasions[kind] ? occasions[kind].groupIds : []);
      const prev = new Set([...box.querySelectorAll('input:checked')].map(i => i.value));
      const sel = box.dataset.touched ? prev : chosen;
      box.innerHTML = groups.length
        ? groups.map(g => `<label class="ks-check-row"><input type="checkbox" value="${esc(g.id)}" ${sel.has(g.id) ? 'checked' : ''}><span class="min-w-0 flex-1 truncate font-medium">${esc(g.name)}</span><span class="shrink-0 text-[12.5px] tabular-nums text-ink dark:text-slate-400">${(kind === 'birthday' ? g.birthdays : g.anniversaries).toLocaleString()} saved</span></label>`).join('')
        : '<div class="px-3.5 py-3 text-sm text-ink dark:text-slate-400">No groups yet.</div>';
    });
  }

  function fillOccasionForms() {
    const ids = (user() && user().senderIds) || [];
    document.querySelectorAll('.occasion-card').forEach(card => {
      const kind = card.dataset.kind;
      const a = occasions[kind];
      card.querySelector('.occ-enabled').checked = a.enabled;
      card.querySelector('.occ-state').textContent = a.enabled ? 'On' : 'Off';
      card.querySelector('.occ-message').value = a.message;
      card.querySelector('.occ-time').value = a.sendTime;
      const sel = card.querySelector('.occ-sender');
      sel.innerHTML = ids.length ? ids.map(id => `<option ${id === a.senderId ? 'selected' : ''}>${esc(id)}</option>`).join('') : '<option value="">No approved sender ID yet</option>';
      sel.disabled = !ids.length;
      card.querySelector('.occ-scope').value = a.groupIds.length ? 'some' : 'all';
      card.querySelector('.occ-groups').classList.toggle('hidden', !a.groupIds.length);
      delete card.querySelector('.occ-groups').dataset.touched;
      const n = occasions.counts[kind];
      card.querySelector('.occ-count').textContent = `${n.toLocaleString()} ${n === 1 ? 'person has' : 'people have'} ${kind === 'birthday' ? 'a birthday' : 'an anniversary'} saved`;
      updateOccChars(card);
      renderOccLast(card, a);
    });
    renderOccasionGroups();
  }

  function renderOccLast(card, a) {
    const el = card.querySelector('.occ-last');
    const r = a.lastRun;
    if (!a.enabled) { setMsg(el, 'Off. Nothing will be sent.'); return; }
    if (!r) { setMsg(el, `On. Next check ${a.sendTime} Ghana time.`); return; }
    if (!r.ok) { setMsg(el, `${r.date}: ${r.error}`, 'error'); return; }
    setMsg(el, `${r.date}: ${r.sent} of ${r.due} sent. Sends daily at ${a.sendTime}.`);
  }

  function updateOccChars(card) {
    const ta = card.querySelector('.occ-message');
    const sample = personalize(ta.value, 'Abena Mensah');
    const uni = /[^\u0000-\u007F]/.test(sample);
    const parts = !sample ? 0 : uni ? (sample.length <= 70 ? 1 : Math.ceil(sample.length / 67)) : (sample.length <= 160 ? 1 : Math.ceil(sample.length / 153));
    card.querySelector('.occ-chars').textContent = `${parts} credit${parts === 1 ? '' : 's'} per person`;
  }

  async function loadOccasions() {
    if (!token()) return;
    try { occasions = await api('GET', '/api/dashboard/automations'); } catch (e) { console.warn('[automations]', e.message); return; }
    fillOccasionForms();
    renderUpcoming();
  }

  function renderUpcoming() {
    const body = $('occasions-upcoming');
    if (!body || !occasions) return;
    const list = occasions.upcoming || [];
    if (!list.length) {
      body.innerHTML = `<tr><td colspan="5" class="py-10 text-center"><div class="font-semibold text-navy-900 dark:text-white">No birthdays or anniversaries in the next 30 days</div><div class="mt-1 text-[13px] text-ink dark:text-slate-400">Import your groups with a Birthday or Anniversary column to fill this in.</div></td></tr>`;
      return;
    }
    body.innerHTML = list.map(p => {
      const a = occasions[p.kind];
      const d = new Date(p.date + 'T12:00:00Z');
      const when = p.inDays === 0 ? 'Today' : p.inDays === 1 ? 'Tomorrow' : `In ${p.inDays} days`;
      const occ = p.kind === 'birthday' ? `Birthday${p.years ? ` <span class="text-ink dark:text-slate-400">· turns ${p.years}</span>` : ''}` : `Anniversary${p.years ? ` <span class="text-ink dark:text-slate-400">· ${p.years} years</span>` : ''}`;
      const wish = a.enabled ? `<span class="ks-pill-ok">At ${esc(a.sendTime)}</span>` : '<span class="ks-pill-muted">Off</span>';
      return `<tr title="${esc(personalize(a.message, p.name))}">
        <td class="whitespace-nowrap"><span class="font-semibold">${d.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })}</span> <span class="text-[12.5px] text-ink dark:text-slate-400">${when}</span></td>
        <td><div class="font-medium">${p.name ? esc(p.name) : '<span class="text-ink">No name</span>'}</div><div class="font-mono text-[11.5px] text-ink dark:text-slate-500">${esc(prettyPhone(p.phone))}</div></td>
        <td class="whitespace-nowrap">${occ}</td>
        <td class="max-w-[160px] truncate">${esc(p.group)}</td>
        <td>${wish}</td>
      </tr>`;
    }).join('');
  }

  function wireOccasionsTab() {
    document.querySelectorAll('.occasion-card').forEach(card => {
      const kind = card.dataset.kind;
      card.querySelector('.occ-message').addEventListener('input', () => updateOccChars(card));
      card.querySelector('.occ-scope').addEventListener('change', (e) => card.querySelector('.occ-groups').classList.toggle('hidden', e.target.value !== 'some'));
      card.querySelector('.occ-groups').addEventListener('change', (e) => { e.currentTarget.dataset.touched = '1'; });
      card.querySelector('.occ-enabled').addEventListener('change', () => card.requestSubmit());
      card.addEventListener('submit', async (e) => {
        e.preventDefault();
        const enabledBox = card.querySelector('.occ-enabled');
        const scope = card.querySelector('.occ-scope').value;
        const groupIds = scope === 'some' ? [...card.querySelectorAll('.occ-groups input:checked')].map(i => i.value) : [];
        if (scope === 'some' && !groupIds.length) { setMsg(card.querySelector('.occ-last'), 'Tick at least one group, or choose everyone.', 'error'); enabledBox.checked = occasions ? occasions[kind].enabled : false; return; }
        const btn = card.querySelector('button[type=submit]');
        btn.disabled = true;
        try {
          const { automation } = await api('PUT', `/api/dashboard/automations/${kind}`, {
            enabled: enabledBox.checked,
            message: card.querySelector('.occ-message').value,
            sendTime: card.querySelector('.occ-time').value,
            senderId: card.querySelector('.occ-sender').value,
            groupIds
          });
          occasions[kind] = automation;
          card.querySelector('.occ-state').textContent = automation.enabled ? 'On' : 'Off';
          setMsg(card.querySelector('.occ-last'), automation.enabled ? `Saved. Sends every day at ${automation.sendTime} Ghana time to whoever has ${kind === 'birthday' ? 'a birthday' : 'an anniversary'} that day.` : 'Saved. Turned off.', 'ok');
          renderUpcoming();
        } catch (ex) {
          enabledBox.checked = occasions ? occasions[kind].enabled : false;
          card.querySelector('.occ-state').textContent = enabledBox.checked ? 'On' : 'Off';
          setMsg(card.querySelector('.occ-last'), ex.message, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     Wiring
     ------------------------------------------------------------------------ */
  document.addEventListener('kebsend:tab', (e) => {
    const tab = e.detail && e.detail.tab;
    if (tab === 'dash-contacts') loadGroups().then(() => { if (!currentGroupId && groups[0]) selectGroup(groups[0].id); else if (currentGroupId) loadContacts(false); });
    else if (tab === 'dash-sms-composer' && !groupsLoaded) loadGroups();
    else if (tab === 'dash-scheduled') loadSchedules();
    else if (tab === 'dash-occasions') loadGroups().then(loadOccasions);
  });

  // Refresh with the rest of the dashboard (after sign-in, sends, top-ups).
  if (typeof window.loadDashboardData === 'function') {
    const original = window.loadDashboardData;
    window.loadDashboardData = async function () {
      const r = await original.apply(this, arguments);
      loadGroups();
      loadSchedules();
      return r;
    };
  }

  function init() {
    wireContactsTab();
    wireScheduledTab();
    wireOccasionsTab();
    if (token()) { loadGroups(); loadSchedules(); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  window.KebAudience = {
    composerSelection() {
      const ids = [...composerSel];
      const count = ids.reduce((n, id) => n + ((groups.find(g => g.id === id) || {}).count || 0), 0);
      return { ids, count };
    },
    composerWhen: () => when,
    scheduleFromComposer,
    openComposer,
    reload() { loadGroups(); loadSchedules(); }
  };
})();
