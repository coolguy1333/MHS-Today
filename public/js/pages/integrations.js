// Teachers' "Connected apps" card on the Profile page (Notifications tab): Google Calendar, Tasks and
// Classroom. The card stays hidden unless the server says it is on (INTEGRATIONS_GOOGLE) for this
// teacher, so while it is off nothing shows and nothing is requested from Google.
(async function () {
  const card = document.getElementById('apps-card');
  if (!card) return;
  let info;
  try { info = await api('GET', '/api/integrations'); } catch (e) { return; }
  if (!info || !info.enabled) return;
  const body = $('apps-body');
  card.hidden = false;

  const MESSAGES = {
    connected: 'Connected.', partial: 'Google did not allow everything you asked for, so some features stay off.',
    denied: 'No problem, nothing was connected.', scope: 'Google did not give MHS Today that permission, so nothing was connected.',
    offline: 'Google did not keep the connection. Try again.', approval: 'Your teacher account is waiting for an admin to approve it.',
    state: 'That sign-in took too long or came from another browser. Try again.', busy: 'Too many tries. Wait a bit and try again.', failed: 'Something went wrong. Try again.'
  };
  const result = new URLSearchParams(location.search).get('apps');

  function connectButton(f) {
    return h('button', {
      class: 'btn small', type: 'button',
      onclick: (e) => busy(e.currentTarget, async () => { location.href = (await api('POST', '/api/integrations/google/connect', { features: [f.id] })).url; })
    }, `Turn on ${f.title}`);
  }

  async function classroomEl() {
    const classes = await api('GET', '/api/classes');
    const [{ courses }, now] = await Promise.all([api('GET', '/api/integrations/google/classroom/courses'), api('GET', '/api/integrations')]);
    const mapped = Object.fromEntries((now.features.find((x) => x.id === 'classroom').mapped || []).map((m) => [m.block, m.courseId]));
    const rows = Object.entries(classes).map(([block, c]) => {
      const select = h('select', { 'aria-label': `Classroom course for ${c.name}` },
        h('option', { value: '' }, 'Not linked'), courses.map((x) => h('option', { value: x.id }, x.section ? `${x.name} (${x.section})` : x.name)));
      select.value = mapped[block] || '';
      select.addEventListener('change', () => busy(select, async () => {
        await api('PUT', '/api/integrations/google/classroom/map', { block, courseId: select.value || null });
        toast(select.value ? 'Linked' : 'Unlinked');
      }));
      return h('label', null, h('span', null, c.name), select);
    });
    return rows.length ? h('div', { class: 'form-grid' }, rows) : h('p', { class: 'small muted' }, 'Add your classes first, then link them to courses.');
  }

  async function render(data) {
    const items = [];
    for (const f of data.features) {
      const extra = [];
      if (f.on && f.id === 'calendar') {
        extra.push(h('button', {
          class: 'btn small secondary', type: 'button',
          onclick: (e) => busy(e.currentTarget, async () => {
            const r = await api('POST', '/api/integrations/google/calendar/sync');
            toast(`Calendar updated: ${r.created} added, ${r.updated} changed, ${r.removed} removed${r.more ? ' (press again for the rest)' : ''}`);
          })
        }, 'Copy my lesson plans now'));
      }
      if (f.on && f.id === 'classroom') {
        const box = h('div', null, h('p', { class: 'small muted' }, 'Loading your courses…'));
        extra.push(box);
        classroomEl().then((el) => fill(box, el)).catch((e) => fill(box, h('p', { class: 'notice error' }, e.message)));
      }
      items.push(h('div', { class: 'stack' },
        h('h3', null, f.title, f.on ? ' (on)' : ''),
        h('p', { class: 'small muted' }, f.summary),
        h('p', { class: 'small muted' }, 'What it can reach: ', f.touches),
        f.on ? extra : connectButton(f)));
    }
    fill(body,
      result && MESSAGES[result] ? h('p', { class: 'notice' }, MESSAGES[result]) : null,
      h('p', { class: 'small muted' }, 'Optional. Each one asks Google only for what it needs, and you can turn them off any time.'),
      items,
      data.connected ? h('p', null, h('button', {
        class: 'linklike danger', type: 'button',
        onclick: (e) => {
          if (!confirm('Disconnect everything? MHS Today stops using your Google account and Google is told to cancel the permission. What was already copied stays in Google.')) return;
          busy(e.currentTarget, async () => { await api('DELETE', '/api/integrations/google'); toast('Disconnected'); render(await api('GET', '/api/integrations')); });
        }
      }, 'Disconnect all')) : null);
  }
  render(info);
})();
