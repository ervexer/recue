import {getBrowserId} from "../collection-storage.js";

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    signal: AbortSignal.any([options.signal, AbortSignal.timeout(options.body instanceof FormData ? 300000 : 30000)].filter(Boolean)),
    credentials: "same-origin",
    headers: {
      Authorization: "Bearer " + getBrowserId(),
      ...options.headers
    }
  });
  if (!response.ok) {
    let message = "Не удалось обработать видео.";
    try {
      const body = await response.json();
      message = body.detail || body.error || message;
    } catch {
      // The server may respond with a non-JSON error.
    }
    throw new Error(message);
  }
  return response.json();
}

async function checkedFetch(path, options = {}) {
  const response = await fetch(path, {
    ...options, credentials: "same-origin",
    headers: {Authorization: "Bearer " + getBrowserId(), ...options.headers}
  });
  if (!response.ok) {
    let message = "Не удалось отправить видео на сервер.";
    try {
      const body = await response.json();
      message = body.detail || body.error || message;
    } catch {}
    throw new Error(message);
  }
  return response;
}

export async function createUploadSession({title, source, en, ru, folderId}) {
  const body = new FormData();
  body.append("title", title);
  if (folderId) body.append("folder_id", folderId);
  body.append("filename", source.name);
  body.append("size", String(source.size));
  if (en) body.append("en", en, en.name);
  if (ru) body.append("ru", ru, ru.name);
  return request("/api/uploads/start", {method: "POST", body});
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Upload paused", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Upload paused", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, {once: true});
  });
}

function sendChunk(path, blob, {offset, total, signal, onChunkProgress}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Upload paused", "AbortError"));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", path);
    xhr.withCredentials = true;
    xhr.timeout = 300000;
    xhr.setRequestHeader("Authorization", "Bearer " + getBrowserId());
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("Upload-Offset", String(offset));
    xhr.setRequestHeader("Upload-Length", String(total));

    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      xhr.abort();
      reject(new DOMException("Upload paused", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, {once: true});

    xhr.upload.onprogress = event => {
      if (event.lengthComputable) onChunkProgress?.(event.loaded);
    };
    xhr.ontimeout = xhr.onerror = () => {
      cleanup();
      reject(new Error("Потеряно соединение с сервером при отправке видео."));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new DOMException("Upload paused", "AbortError"));
    };
    xhr.onload = () => {
      cleanup();
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(body?.detail || body?.error || "Не удалось отправить видео на сервер."));
        return;
      }
      resolve(body);
    };
    xhr.send(blob);
  });
}

export async function resumeUpload(id, source, onProgress, signal) {
  let media = await request("/api/uploads/" + encodeURIComponent(id), {signal});
  if (media.status === "failed") {
    await checkedFetch("/api/uploads/" + encodeURIComponent(id) + "/retry", {method: "POST", signal});
    media = {...media, status: "processing", processing_progress: 0, processing_stage: "queued"};
  }
  let offset = media.uploaded_bytes || 0;
  const total = media.total_bytes || source?.size || 0;
  onProgress?.({
    uploadedBytes: offset,
    totalBytes: total,
    phase: media.status,
    processingProgress: media.processing_progress ?? 0,
    processingStage: media.processing_stage || null
  });
  while (media.status === "uploading" && offset < total) {
    if (!source || source.size !== total) throw new Error("Выберите исходный видеофайл того же размера, чтобы продолжить загрузку.");
    const end = Math.min(offset + 8 * 1024 * 1024, total);
    const result = await sendChunk("/api/uploads/" + encodeURIComponent(id) + "/source", source.slice(offset, end), {
      offset,
      total,
      signal,
      onChunkProgress: loaded => {
        onProgress?.({
          uploadedBytes: Math.min(total, offset + loaded),
          totalBytes: total,
          phase: "uploading",
          processingProgress: 0,
          processingStage: null
        });
      }
    });
    offset = result.uploaded_bytes;
    media = {...media, ...result};
    onProgress?.({
      uploadedBytes: offset,
      totalBytes: total,
      phase: result.status,
      processingProgress: result.processing_progress ?? 0,
      processingStage: result.processing_stage || null
    });
  }
  let pollFailures = 0;
  while (media.status === "processing" || media.status === "uploading") {
    await delay(1200, signal);
    try {
      media = await request("/api/uploads/" + encodeURIComponent(id), {signal});
      pollFailures = 0;
    } catch (error) {
      if (error.name === "AbortError") throw error;
      pollFailures += 1;
      if (pollFailures >= 5) throw error;
      continue;
    }
    onProgress?.({
      uploadedBytes: media.uploaded_bytes || total,
      totalBytes: total,
      phase: media.status,
      processingProgress: media.processing_progress ?? 0,
      processingStage: media.processing_stage || null
    });
  }
  if (media.status === "failed") throw new Error(media.error || "Не удалось обработать видео.");
  if (media.status !== "ready") throw new Error("Сервер вернул неизвестный статус загрузки.");
  return {...media, url: media.hls, wordSourceId: media.wordSourceId || crypto.randomUUID()};
}

async function uploadToServer({title, source, en, ru}) {
  const body = new FormData();
  body.append("title", title);
  body.append("file", source, source.name);
  if (en) body.append("en", en, en.name);
  if (ru) body.append("ru", ru, ru.name);

  const {id} = await request("/api/uploads", {method: "POST", body});
  const deadline = Date.now() + 60 * 60 * 1000;
  while (Date.now() < deadline) {
    const media = await request("/api/uploads/" + encodeURIComponent(id));
    if (media.status === "ready") return media;
    if (media.status === "failed") throw new Error(media.error || "Не удалось обработать видео.");
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
  throw new Error("Обработка видео занимает слишком долго. Проверьте список загрузок позже.");
}

export function isYouTubeUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value.trim());
    const host = parsed.hostname.toLowerCase();
    return [
      "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com",
      "youtu.be", "www.youtu.be", "youtube-nocookie.com", "www.youtube-nocookie.com"
    ].includes(host);
  } catch {
    return false;
  }
}

async function createLinkedUpload({title, url, en, ru, folderId}) {
  const body = new FormData();
  if (folderId) body.append("folder_id", folderId);
  body.append("url", url.trim());
  body.append("title", (title || "").trim());
  if (en) body.append("en", en, en.name);
  if (ru) body.append("ru", ru, ru.name);
  const media = await request(isYouTubeUrl(url) ? "/api/uploads/youtube" : "/api/uploads/link", {method: "POST", body});
  return {
    ...media,
    url: media.url,
    hls: null,
    wordSourceId: media.wordSourceId || crypto.randomUUID()
  };
}

export async function createUpload({title, source, en, ru, folderId}) {
  if (typeof source === "string") {
    return createLinkedUpload({title, url: source, en, ru, folderId});
  }

  const media = await uploadToServer({title, source, en, ru});
  return {
    ...media, url: media.hls, hls: media.hls,
    wordSourceId: media.wordSourceId || crypto.randomUUID()
  };
}

// A running development server may predate the placement endpoint. Keep
// edits in this browser until it restarts, then flush them to PostgreSQL.
const draftsKey = "recue-dev-library-moves-v1";
function readDrafts() {
  try { return JSON.parse(localStorage.getItem(draftsKey)) || {}; }
  catch { return {}; }
}

export async function savePlacement(kind, id, folderId, hidden, local = false) {
  if (local) {
    const drafts = readDrafts();
    drafts[kind + ":" + id] = {kind, id, folderId, hidden};
    localStorage.setItem(draftsKey, JSON.stringify(drafts));
    return;
  }
  await request("/api/uploads/library/" + kind + "/" + encodeURIComponent(id), {
    method: "PUT", headers: {"Content-Type": "application/json"}, body: JSON.stringify({folderId, hidden})
  });
}

export async function listLibrary(signal, development) {
  const {items, folders = [], series = [], placements} = await request("/api/uploads", {signal});
  const local = development && !placements;
  if (development) {
    const drafts = readDrafts();
    const entries = Object.entries(drafts);
    for (const [key, draft] of entries) {
      if (signal.aborted) break;
      const target = draft.kind === "series" ? series : items;
      let item = target.find(row => row.id === draft.id);
      if (!item && draft.kind === "series") {
        item = {id: draft.id};
        series.push(item);
      }
      if (!item) {
        delete drafts[key];
        continue;
      }
      const folderId = folders.some(folder => folder.id === draft.folderId) ? draft.folderId : null;
      if (!local) {
        try {
          await savePlacement(draft.kind, draft.id, folderId, draft.hidden);
          delete drafts[key];
        } catch {
          // Keep the change for a later retry without blocking the rest of the library.
        }
      }
      Object.assign(item, {folderId, hidden: draft.hidden});
    }
    if (entries.length && !signal.aborted) {
      if (Object.keys(drafts).length) localStorage.setItem(draftsKey, JSON.stringify(drafts));
      else localStorage.removeItem(draftsKey);
    }
  }
  const uploads = [], pending = [];
  for (const item of items) {
    if (item.status === "ready") uploads.push({...item, url: item.hls || item.url});
    else pending.push(item);
  }
  return {uploads, pending, folders, series, local};
}

export function saveFolder(folder) {
  return request("/api/uploads/folders", {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(folder)
  });
}

export async function deleteFolderById(id, parentId, removedIds, local) {
  await request("/api/uploads/folders/" + encodeURIComponent(id), {method: "DELETE"});
  if (local) {
    const drafts = readDrafts();
    for (const draft of Object.values(drafts)) {
      if (removedIds.has(draft.folderId)) draft.folderId = parentId;
    }
    localStorage.setItem(draftsKey, JSON.stringify(drafts));
  }
}

export async function deleteUpload(id) {
  return request("/api/uploads/" + encodeURIComponent(id), {method: "DELETE"});
}

export async function publishUpload(id, details) {
  return request("/api/uploads/" + encodeURIComponent(id) + "/publish", {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(details)
  });
}
