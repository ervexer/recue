import {createContext, useEffect, useRef, useState} from "react";
import {getBrowserId} from "./collection-storage.js";

export const Playback = createContext(null);

function identity(film) {
  const slug = film.slug || film.image || film.id;
  const source = film.image || film.slug || film.seasons ? "public" : "private";
  return {source, slug};
}

function request(item) {
  return fetch("/api/playback", {
    method: item ? "PUT" : "GET", keepalive: Boolean(item),
    headers: {Authorization: "Bearer " + getBrowserId(), "Content-Type": "application/json"},
    body: item && JSON.stringify(item)
  }).then(response => {
    if (!response.ok) throw new Error();
    return response.json();
  });
}

export function usePlayback(account) {
  const key = "recue-playback:" + account?.id;
  const [items, setItems] = useState(() => {
    try { return account && JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
  });
  const latest = useRef(items);
  const [failed, setFailed] = useState(false);

  function merge(changes) {
    const next = {...latest.current};
    for (const item of changes) {
      const id = item.source + ":" + item.slug;
      if (!next[id] || next[id].modified <= item.modified) next[id] = item;
    }
    latest.current = next;
    setItems(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Database stays available. */ }
  }

  useEffect(() => {
    if (!account) return;
    let active = true;
    function load() {
      request().then(data => {
        if (!active || !data.configured) return;
        merge(data.items);
        for (const item of Object.values(latest.current)) {
          if (item.pending) sync(item);
        }
      }).catch(() => { if (active) setFailed(true); });
    }
    load();
    window.addEventListener("online", load);
    return () => {
      active = false;
      window.removeEventListener("online", load);
    };
  }, [key]);

  function sync(item) {
    request(item).then(data => {
      if (!data.configured) return;
      merge([{...item, pending: false}]);
      setFailed(false);
    }).catch(() => setFailed(true));
  }

  function get(film) {
    const {source, slug} = identity(film);
    return latest.current[source + ":" + slug] || {};
  }

  function save(film, position, watched = false) {
    if (!account || !Number.isFinite(position)) return;
    const previous = get(film);
    position = Math.max(0, Math.round(position * 1000));
    if (previous.position === position && previous.watched === watched && !previous.pending) return;
    const item = {...identity(film), position, watched, pending: true,
      modified: Math.max(Date.now(), (previous.modified || 0) + 1)};
    merge([item]);
    sync(item);
  }
  return {get, save, failed, enabled: Boolean(account)};
}
