import {getBrowserId} from "../collection-storage.js";

async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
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

async function subtitleBlob(file) {
  if (!file) return null;
  let content = (await file.text()).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!content.startsWith("WEBVTT")) {
    content = "WEBVTT\n\n" + content.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  }
  return new Blob([content], {type: "text/vtt"});
}

export async function createUploadSession({title, source, en, ru}) {
  const body = new FormData();
  body.append("title", title);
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
    xhr.onerror = () => {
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

export async function createYouTubeUpload({title, url, en, ru}) {
  const body = new FormData();
  body.append("url", url.trim());
  body.append("title", (title || "").trim());
  if (en) body.append("en", en, en.name);
  if (ru) body.append("ru", ru, ru.name);
  const media = await request("/api/uploads/youtube", {method: "POST", body});
  return {
    ...media,
    url: media.url,
    hls: null,
    wordSourceId: media.wordSourceId || crypto.randomUUID()
  };
}

export async function createUpload({title, source, en, ru}) {
  if (typeof source === "string") {
    if (isYouTubeUrl(source)) {
      return createYouTubeUpload({title, url: source, en, ru});
    }
    const entries = await Promise.all([["en", en], ["ru", ru]].map(async ([lang, file]) => {
      const blob = await subtitleBlob(file);
      return blob ? {
        id: "file-" + lang, lang, label: (lang === "en" ? "English" : "Russian") + " (file)",
        url: URL.createObjectURL(blob)
      } : null;
    }));
    return {
      id: crypto.randomUUID(),
      title, url: source, hls: null, audio: [], subtitles: entries.filter(Boolean), warnings: [],
      wordSourceId: crypto.randomUUID()
    };
  }

  const media = await uploadToServer({title, source, en, ru});
  return {
    ...media, url: media.hls, hls: media.hls,
    wordSourceId: media.wordSourceId || crypto.randomUUID()
  };
}

export async function listUploads() {
  const result = await request("/api/uploads");
  return result.items.filter(item => item.status === "ready").map(item => ({...item, url: item.hls || item.url}));
}

export async function listPendingUploads() {
  const result = await request("/api/uploads");
  return result.items.filter(item => item.status !== "ready");
}

export async function deleteUpload(id) {
  return request("/api/uploads/" + encodeURIComponent(id), {method: "DELETE"});
}

export async function publishUpload(id, details) {
  return request("/api/uploads/" + encodeURIComponent(id) + "/publish", {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(details)
  });
}
