import {useEffect, useRef, useState} from "react";
import {databaseCatalog, defaultCatalog, watchLink} from "./media.js";
import {getBrowserId} from "./collection-storage.js";

export function useCatalog() {
  const [catalog, setCatalog] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/catalog", {signal: controller.signal})
      .then(response => response.ok ? response.json() : null)
      .then(data => { if (data?.configured) setCatalog(databaseCatalog(data)); })
      .catch(() => {}); // The bundled catalog is available while the database is offline.
    return () => controller.abort();
  }, []);
  async function removeFilm(slug) {
    const response = await fetch("/api/catalog/" + encodeURIComponent(slug), {
      method: "DELETE", signal: AbortSignal.timeout(25000)
    }).catch(() => null);
    if (!response?.ok) {
      const message = response?.status === 401 || response?.status === 403
        ? "Sign in as an administrator to delete a catalog film."
        : "Could not delete the film from the catalog. Try again.";
      throw new Error(message);
    }
    setCatalog(current => ({...current, films: current.films.filter(film => film.image !== slug)}));
  }

  return {catalog: catalog ?? defaultCatalog, editable: Boolean(catalog), removeFilm};
}

function bookmarkRequest(slug, saved) {
  const headers = {Authorization: "Bearer " + getBrowserId()};
  const options = {headers, signal: AbortSignal.timeout(25000)};
  let path = "/api/saved-videos";
  if (slug) {
    path += "/" + encodeURIComponent(slug);
    headers["Content-Type"] = "application/json";
    options.method = "PUT";
    options.body = JSON.stringify({saved});
  }
  return fetch(path, options).then(response => {
    if (!response.ok) throw new Error("Could not sync bookmarks");
    return response.json();
  });
}

export function useSavedVideos(catalog, uploads, enabled) {
  const [saved, showSaved] = useState(new Set());
  const [bookmarkFailed, showFailure] = useState(false);
  const selection = useRef(new Set());
  const touched = useRef(new Map());
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    bookmarkRequest().then(data => {
      if (!active || !data.configured) return;
      for (const video of data.items) {
        const key = watchLink(video.type === "film" ? {image: video.slug} : {id: video.slug});
        if (!touched.current.has(key)) selection.current.add(key);
      }
      showSaved(new Set(selection.current));
    }).catch(() => {});
    return () => { active = false; };
  }, [enabled]);

  function toggleFilm(film) {
    if (!enabled) return;
    const key = watchLink(film);
    const next = !selection.current.has(key);
    function apply(value) {
      if (value) selection.current.add(key);
      else selection.current.delete(key);
      showSaved(new Set(selection.current));
    }
    apply(next);
    if (film.url) return;

    const change = {};
    touched.current.set(key, change);
    queue.current = queue.current.then(async () => {
      try {
        await bookmarkRequest(film.image ?? film.id, next);
        if (touched.current.get(key) === change) showFailure(false);
      } catch {
        if (touched.current.get(key) === change) {
          apply(!next);
          showFailure(true);
        }
      }
    });
  }

  const available = new Map([...uploads, ...catalog.films, ...catalog.examples].map(film => [watchLink(film), film]));
  const savedFilms = [...saved].map(key => available.get(key)).filter(Boolean);
  return {savedFilms, isSaved: film => saved.has(watchLink(film)), toggleFilm, bookmarkFailed};
}
