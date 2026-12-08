import {useEffect, useState} from "react";
import {favorites, isCollectionState} from "./collection-state.js";

const storageKey = "recue-collections-v1";
const browserKey = "recue-collections-browser";
let browserId;

export function readLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (isCollectionState(saved)) return saved;
  } catch {
    // Browser storage can be unavailable.
  }
  return {groups: [favorites], words: []};
}

function writeLocal(collections) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(collections));
  } catch {
    // Keep the data in the current session when storage is unavailable.
  }
}

export function getBrowserId() {
  if (browserId) return browserId;
  const id = crypto.randomUUID();
  try {
    const savedId = localStorage.getItem(browserKey);
    if (savedId) return browserId = savedId;
    localStorage.setItem(browserKey, id);
  } catch {
    // The generated key still isolates this session.
  }
  browserId = id;
  return id;
}

export function resetGuestStorage() {
  browserId = crypto.randomUUID();
  try {
    localStorage.setItem(browserKey, browserId);
    localStorage.removeItem(storageKey);
  } catch {
    // Keep the new guest key in this session when storage is unavailable.
  }
}

async function requestCollections(id, update) {
  const headers = {Authorization: "Bearer " + id};
  const options = {headers, signal: AbortSignal.timeout(25000)};
  if (update) {
    headers["Content-Type"] = "application/json";
    options.method = "PUT";
    options.body = JSON.stringify(update);
  }
  const response = await fetch("/api/collections", options);
  if (!response.ok && response.status !== 409) throw new Error("Collections request failed");
  return {conflict: response.status === 409, data: await response.json()};
}

function applyUpdates(base, updates) {
  const state = updates.reduce((current, update) => update(current), base);
  const groupIds = new Set(state.groups.map(group => group.id));
  if (state.words.every(word => groupIds.has(word.groupId))) return state;
  return {...state, words: state.words.map(word =>
    groupIds.has(word.groupId) ? word : {...word, groupId: favorites.id})};
}

export function useCollections(useBrowserStorage, enabled) {
  const [store] = useState(() => ({
    base: useBrowserStorage ? readLocal() : {groups: [favorites], words: []}, pending: [], busy: false
  }));
  const [collections, showCollections] = useState(store.base);
  const [failed, showFailure] = useState(false);

  async function sync() {
    if (!enabled || store.busy) return;
    store.busy = true;
    try {
      if (store.configured === undefined) {
        store.id ??= getBrowserId();
        const {data} = await requestCollections(store.id);
        store.configured = data.configured;
        store.revision = data.revision;
        store.importLocal = store.configured && !data.collections &&
          (store.base.groups.length > 1 || store.base.words.length > 0);
        store.base = data.collections ?? store.base;
        showCollections(applyUpdates(store.base, store.pending));
      }

      let conflicts = 0;
      while (store.pending.length || store.importLocal) {
        const count = store.pending.length;
        const next = applyUpdates(store.base, store.pending.slice(0, count));
        if (store.configured) {
          const {conflict, data} = await requestCollections(store.id, {revision: store.revision, collections: next});
          store.revision = data.revision;
          if (conflict) {
            store.base = data.collections;
            store.importLocal = false;
            if (++conflicts >= 3) throw new Error("Collections changed in another tab");
            continue;
          }
        } else if (useBrowserStorage) {
          writeLocal(next);
        }

        store.base = next;
        store.importLocal = false;
        conflicts = 0;
        store.pending.splice(0, count);
        showCollections(applyUpdates(store.base, store.pending));
      }
      showCollections(store.base);
      showFailure(false);
    } catch {
      showFailure(true);
    } finally {
      store.busy = false;
    }
  }

  useEffect(() => { void sync(); }, [enabled]);

  function setCollections(update) {
    if (!enabled) return;
    store.pending.push(update);
    showCollections(applyUpdates(store.base, store.pending));
    void sync();
  }

  return {collections, setCollections, failed, retry: sync};
}
