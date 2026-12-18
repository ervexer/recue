import {getBrowserId} from "../collection-storage.js";

const sessionCache = new Map();
const lookupCache = new Map();

async function requestTranslation(path, payload, signal, timeout, fallback) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)].filter(Boolean)),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + getBrowserId()
    },
    body: JSON.stringify(payload)
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const message = body?.detail || body?.error;
    throw new Error(typeof message === "string" ? message : fallback);
  }
  return body;
}

function normalizedWords(text) {
  return text.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu)?.join(" ") || "";
}

// Rank locally for this cue only. Keep the cached dictionary order for other scenes.
function preferCaptionMatch(result, caption) {
  if (!caption || result.options.length < 2) return result;
  const line = " " + normalizedWords(caption) + " ";
  let best = 0, length = 0;
  result.options.forEach(({text}, index) => {
    const phrase = normalizedWords(text);
    if (phrase.length > length && line.includes(" " + phrase + " ")) {
      best = index;
      length = phrase.length;
    }
  });
  if (!best) return result;
  const options = [...result.options];
  const [match] = options.splice(best, 1);
  return {...result, options: [match, ...options]};
}

export async function lookupTranslations({word, signal, caption}) {
  const result = await dictionaryEntry(word, signal);
  return preferCaptionMatch(result, caption);
}

async function dictionaryEntry(word, signal) {
  if (lookupCache.has(word)) return lookupCache.get(word);
  const fallback = "Translation unavailable.";
  const body = await requestTranslation("/api/translate", {word}, signal, 16000, fallback);
  if (!Array.isArray(body?.translations)) throw new Error(fallback);
  if (lookupCache.size >= 250) lookupCache.delete(lookupCache.keys().next().value);
  const result = {
    options: body.translations,
    transcription: body.transcription || "",
    sources: body.sources || []
  };
  lookupCache.set(word, result);
  return result;
}

export async function analyzePhrase({word, context = "", before = "", after = "", targetLanguage = "ru", force = false, signal} = {}) {
  const key = JSON.stringify([targetLanguage, word, context, before, after].map(value => value.trim().toLowerCase()));
  if (!force && sessionCache.has(key)) {
    return sessionCache.get(key);
  }
  const fallback = "Не удалось получить разбор от ИИ.";
  const body = await requestTranslation("/api/ai/analyze", {
    word, context, before, after, target_language: targetLanguage, force
  }, signal, 60000, fallback);
  if (typeof body?.translation !== "string") throw new Error(fallback);
  if (sessionCache.size >= 250) sessionCache.delete(sessionCache.keys().next().value);
  sessionCache.set(key, body);
  return body;
}
