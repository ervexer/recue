import {getBrowserId} from "../collection-storage.js";

const sessionCache = new Map();

export async function analyzePhrase({word, context = "", before = "", after = "", targetLanguage = "ru", force = false, signal} = {}) {
  const key = JSON.stringify([targetLanguage, word, context, before, after].map(value => value.trim().toLowerCase()));
  if (!force && sessionCache.has(key)) {
    return sessionCache.get(key);
  }
  const response = await fetch("/api/ai/analyze", {
    method: "POST",
    credentials: "same-origin",
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)].filter(Boolean)),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + getBrowserId()
    },
    body: JSON.stringify({
      word,
      context,
      before,
      after,
      target_language: targetLanguage,
      force
    })
  });
  let body = null;
  try { body = await response.json(); } catch {}
  if (!response.ok) {
    throw new Error(body?.detail || body?.error || "Не удалось получить разбор от ИИ.");
  }
  if (!body || typeof body.translation !== "string") throw new Error("Не удалось получить разбор от ИИ.");
  if (sessionCache.size >= 250) sessionCache.delete(sessionCache.keys().next().value);
  sessionCache.set(key, body);
  return body;
}
