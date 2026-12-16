import {useEffect, useMemo, useRef, useState} from "react";
import {databaseCatalog, defaultCatalog, watchLink} from "./media.js";
import {getBrowserId} from "./collection-storage.js";

export function useCatalog(language) {
  const [catalog, setCatalog] = useState(null);
  const [status, setStatus] = useState("loading");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setStatus("loading");
    fetch("/api/catalog", {signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)])})
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.configured) setCatalog(databaseCatalog(data));
        setStatus("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setStatus("failed"); });
    return () => controller.abort();
  }, [attempt]);
  async function refresh() {
    const response = await fetch("/api/catalog");
    if (!response.ok) throw new Error("Could not reload catalog.");
    setCatalog(databaseCatalog(await response.json()));
  }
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

  const localized = useMemo(() => {
    if (!catalog) return defaultCatalog;
    const films = catalog.films.map(film => ({
      ...film,
      originalTitle: film.title,
      originalDescription: film.description,
      title: language === "ru" && film.title_ru || film.title,
      description: language === "ru" && film.description_ru || film.description
    }));
    return {...catalog, films};
  }, [catalog, language]);
  return {catalog: localized, editable: Boolean(catalog), status, retryCatalog: () => setAttempt(n => n + 1), refresh, removeFilm};
}

function bookmarkRequest(slug, saved, personal = false) {
  const headers = {Authorization: "Bearer " + getBrowserId()};
  const options = {headers, signal: AbortSignal.timeout(25000)};
  let path = "/api/saved-videos";
  if (slug) {
    path += "/" + encodeURIComponent(slug);
    headers["Content-Type"] = "application/json";
    options.method = "PUT";
    options.body = JSON.stringify({saved, private: personal});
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
    const personal = Boolean(film.url && !film.image);

    const change = {};
    touched.current.set(key, change);
    queue.current = queue.current.then(async () => {
      try {
        await bookmarkRequest(film.image ?? film.id, next, personal);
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
