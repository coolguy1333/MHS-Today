// The "Connected apps" card on the Profile page (Notifications tab): Google Calendar (students and
// teachers, kept in step both ways) and Google Tasks (teachers). The card stays hidden unless the server
// says it is on (INTEGRATIONS_GOOGLE) for this account, so while it is off nothing shows and nothing is
// requested from Google (someone who connected before it was turned off sees only Disconnect).
(async function () {
  const card = document.getElementById('apps-card');
  if (!card) return;
  let info;
  try { info = await api('GET', '/api/integrations'); } catch (e) { return; }
  if (!info || (!info.enabled && !info.connected)) return;
  const body = $('apps-body');
  card.hidden = false;
  // switched off by the school or the site while this account was connected: only a way out
  if (!info.enabled) {
    fill(body,
      h('p', { class: 'small muted' }, 'Connected apps are turned off right now, so MHS Today is not using your Google account. You can still disconnect, which also tells Google to cancel the permission.'),
      h('p', null, h('button', {
        class: 'btn small danger', type: 'button',
        onclick: (e) => busy(e.currentTarget, async () => { await api('DELETE', '/api/integrations/google'); toast('Disconnected'); card.hidden = true; })
      }, 'Disconnect')));
    return;
  }

  const MESSAGES = {
    connected: 'Connected.', partial: 'Google did not allow everything you asked for, so some features stay off.',
    denied: 'No problem, nothing was connected.', scope: 'Google did not give MHS Today that permission, so nothing was connected.',
    offline: 'Google did not keep the connection. Try again.', approval: 'This account can\'t connect Google apps right now.',
    state: 'That sign-in took too long or came from another browser. Try again.', busy: 'Too many tries. Wait a bit and try again.', failed: 'Something went wrong. Try again.'
  };
  const result = new URLSearchParams(location.search).get('apps');

  function connectButton(f) {
    return h('button', {
      class: 'btn small', type: 'button',
      onclick: (e) => busy(e.currentTarget, async () => { location.href = (await api('POST', '/api/integrations/google/connect', { features: [f.id] })).url; })
    }, `Turn on ${f.title}`);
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
            const back = r.fromGoogle + r.imported;
            toast(`Synced: ${r.created} added, ${r.updated} changed, ${r.removed} removed in Google${back ? `; ${back} brought in from Google` : ''}${r.putBack ? `; ${r.putBack} put back` : ''}${r.more ? ' (press again for the rest)' : ''}`);
          })
        }, 'Sync now'));
        extra.push(h('p', { class: 'small muted' }, 'It also syncs by itself every 15 minutes. Change or delete your own events, to-dos and the tests you added in Google Calendar and MHS Today changes too. Students: a new event you make there becomes a private MHS Today event. Changes to anything else are put back.'));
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
