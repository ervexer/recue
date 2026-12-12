import {getBrowserId} from "../collection-storage.js";

const sessionCache = new Map();

function cacheKey(word, context, targetLanguage) {
  return `${targetLanguage}::${word.trim().toLowerCase()}::${(context || "").trim().toLowerCase()}`;
}

export async function analyzePhrase({word, context = "", targetLanguage = "ru", force = false, signal} = {}) {
  const key = cacheKey(word, context, targetLanguage);
  if (!force && sessionCache.has(key)) {
    return sessionCache.get(key);
  }
  const response = await fetch("/api/ai/analyze", {
    method: "POST",
    credentials: "same-origin",
    signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + getBrowserId()
    },
    body: JSON.stringify({
      word,
      context,
      target_language: targetLanguage,
      force
    })
  });
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) {
    throw new Error(body?.detail || body?.error || "Не удалось получить разбор от ИИ.");
  }
  sessionCache.set(key, body);
  return body;
}
