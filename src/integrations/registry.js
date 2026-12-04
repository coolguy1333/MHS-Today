'use strict';
// Providers (Calendar, Tasks, Classroom) register here. A provider is:
//   { id, status(user, conn) -> small public object,
//     push(ctx, user, payload) -> result,        // send something to Google
//     sync(ctx, user, opts) -> result,           // push everything that changed (optional)
//     disconnect(user, conn) }                   // forget what it kept (optional)
// connect/disconnect of the Google grant itself belong to the core (index.js), because one grant covers
// several providers (incremental scopes). `ctx` = { call(user, method, url, body), api, state, ... }.
const { FEATURES } = require('./scopes');

function createRegistry() {
  const providers = new Map();
  return {
    register(p) {
      if (!p || !FEATURES[p.id]) throw new Error(`unknown integration ${p && p.id}`);
      if (providers.has(p.id)) throw new Error(`integration ${p.id} registered twice`);
      if (typeof p.status !== 'function') throw new Error(`integration ${p.id} needs status()`);
      providers.set(p.id, p);
      return p;
    },
    get: (id) => providers.get(id) || null,
    list: () => [...providers.values()]
  };
}

module.exports = { createRegistry };
