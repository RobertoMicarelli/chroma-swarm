// Bus eventi sincrono condiviso da tutti i moduli: niente dipendenze, niente DOM.
// Tollera iscrizioni e disiscrizioni durante l'emissione (copy-on-write sulla lista)
// e isola gli errori di un handler perche' non blocchino gli altri.

/** name -> { handlers: [entry], depth: numero di emit annidati in corso } */
const channels = new Map();

function channelOf(name) {
  let c = channels.get(name);
  if (!c) {
    c = { handlers: [], depth: 0 };
    channels.set(name, c);
  }
  return c;
}

/**
 * Toglie un handler. Se un emit sta iterando la lista, la clona prima di modificarla:
 * il ciclo in corso continua sulla vecchia copia e salta le voci marcate `dead`.
 */
function detach(c, entry) {
  if (entry.dead) return;
  entry.dead = true;
  const list = c.depth > 0 ? (c.handlers = c.handlers.slice()) : c.handlers;
  const i = list.indexOf(entry);
  if (i >= 0) list.splice(i, 1);
}

function attach(name, fn, once) {
  const c = channelOf(name);
  const entry = { fn, once, dead: false };
  const list = c.depth > 0 ? (c.handlers = c.handlers.slice()) : c.handlers;
  list.push(entry);
  return () => detach(c, entry);
}

/** Rilancia l'errore fuori dal bus, senza interrompere gli altri handler. */
function rethrowAsync(err) {
  queueMicrotask(() => {
    throw err;
  });
}

export const bus = {
  /** Iscrive un handler; ritorna la funzione di disiscrizione (idempotente). */
  on(name, fn) {
    return attach(name, fn, false);
  },

  /** Come on(), ma l'handler viene staccato appena prima della sua unica chiamata. */
  once(name, fn) {
    return attach(name, fn, true);
  },

  off(name, fn) {
    const c = channels.get(name);
    if (!c) return;
    const list = c.handlers;
    for (let i = 0; i < list.length; i++) {
      if (list[i].fn === fn) {
        detach(c, list[i]);
        return;
      }
    }
  },

  emit(name, payload) {
    const c = channels.get(name);
    if (!c) return;
    const list = c.handlers;
    if (list.length === 0) return;
    c.depth++;
    try {
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.dead) continue;
        if (entry.once) detach(c, entry);
        try {
          entry.fn(payload);
        } catch (err) {
          rethrowAsync(err);
        }
      }
    } finally {
      c.depth--;
      if (c.depth === 0 && c.handlers.length === 0) channels.delete(name);
    }
  },

  /** Svuota un canale; senza argomenti svuota tutto il bus. */
  clear(name) {
    if (name === undefined) {
      channels.clear();
      return;
    }
    const c = channels.get(name);
    if (!c) return;
    const list = c.handlers;
    for (let i = 0; i < list.length; i++) list[i].dead = true;
    c.handlers = [];
    if (c.depth === 0) channels.delete(name);
  },
};

/** Scorciatoia: emit('sfx', {...}) invece di bus.emit(...). */
export function emit(name, payload) {
  bus.emit(name, payload);
}
