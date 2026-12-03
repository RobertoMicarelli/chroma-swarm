// Pool di oggetti riusabili e rimozione in-place per gli array caldi (proiettili, particelle,
// detriti): a regime nessuna allocazione in get/release, lista `active` compattata con swap-remove.
// Nessuna dipendenza.

/** Indice dell'oggetto dentro `active`, scritto dal pool: -1 quando l'oggetto e' libero. */
const INDEX = '_poolIndex';

/**
 * Crea un pool: factory() costruisce un nuovo oggetto, reset(obj) lo ripulisce al rientro.
 * Ritorna { get, release, active, releaseAll, size }.
 */
export function makePool(factory, reset, initial = 64) {
  const active = [];
  const free = [];
  const prefill = initial > 0 ? Math.floor(initial) : 0;
  for (let i = 0; i < prefill; i++) {
    const obj = factory();
    obj[INDEX] = -1;
    free.push(obj);
  }

  function get() {
    const obj = free.length > 0 ? free.pop() : factory();
    obj[INDEX] = active.length;
    active.push(obj);
    return obj;
  }

  function release(obj) {
    if (!obj) return;
    const i = obj[INDEX];
    if (i === undefined || i < 0 || active[i] !== obj) return;
    const last = active.pop();
    if (i < active.length) {
      active[i] = last;
      last[INDEX] = i;
    }
    obj[INDEX] = -1;
    reset(obj);
    free.push(obj);
  }

  function releaseAll() {
    for (let i = active.length - 1; i >= 0; i--) {
      const obj = active[i];
      obj[INDEX] = -1;
      reset(obj);
      free.push(obj);
    }
    active.length = 0;
  }

  return {
    get,
    release,
    active,
    releaseAll,
    get size() {
      return active.length + free.length;
    },
  };
}

/**
 * Rimuove in-place gli elementi per cui isDead(item) e' vero, con swap-remove in O(n).
 * onDead(item) e' opzionale. L'ordine dell'array non viene conservato; ritorna i rimossi.
 */
export function sweep(array, isDead, onDead) {
  let removed = 0;
  for (let i = array.length - 1; i >= 0; i--) {
    const item = array[i];
    if (!isDead(item)) continue;
    const last = array.pop();
    if (i < array.length) array[i] = last;
    if (onDead) onDead(item);
    removed++;
  }
  return removed;
}
