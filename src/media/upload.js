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

export async function resumeUpload(id, source, onProgress, signal) {
  let media = await request("/api/uploads/" + encodeURIComponent(id), {signal});
  if (media.status === "failed") {
    await checkedFetch("/api/uploads/" + encodeURIComponent(id) + "/retry", {method: "POST", signal});
    media = {...media, status: "processing"};
  }
  let offset = media.uploaded_bytes || 0;
  const total = media.total_bytes || source?.size || 0;
  onProgress?.({uploadedBytes: offset, totalBytes: total, phase: media.status});
  while (media.status === "uploading" && offset < total) {
    if (!source || source.size !== total) throw new Error("Выберите исходный видеофайл того же размера, чтобы продолжить загрузку.");
    const end = Math.min(offset + 8 * 1024 * 1024, total);
    const response = await checkedFetch("/api/uploads/" + encodeURIComponent(id) + "/source", {
      method: "PUT", body: source.slice(offset, end), signal,
      headers: {"Content-Type": "application/octet-stream", "Upload-Offset": String(offset), "Upload-Length": String(total)}
    });
    const result = await response.json();
    offset = result.uploaded_bytes;
    media = {...media, ...result};
    onProgress?.({uploadedBytes: offset, totalBytes: total, phase: result.status});
  }
  while (media.status === "processing" || media.status === "uploading") {
    await delay(1200, signal);
    media = await request("/api/uploads/" + encodeURIComponent(id), {signal});
    onProgress?.({uploadedBytes: media.uploaded_bytes || total, totalBytes: total, phase: media.status});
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

export async function createUpload({title, source, en, ru}) {
  if (typeof source === "string") {
    const entries = await Promise.all([["en", en], ["ru", ru]].map(async ([lang, file]) => {
      const blob = await subtitleBlob(file);
      return blob ? {
        id: "file-" + lang, lang, label: (lang === "en" ? "English" : "Russian") + " (file)",
        url: URL.createObjectURL(blob)
      } : null;
    }));
    return {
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
  return result.items.filter(item => item.status === "ready").map(item => ({...item, url: item.hls}));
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
