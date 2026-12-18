import {t} from "./i18n.js";
import React, {useEffect, useRef, useState} from "react";
import {captionParts, dialogueHints, selectedPhrase} from "./media/dialogue.js";
import {Playback} from "./playback.js";
import {ContextText} from "./collections.jsx";
import {Choice} from "./Choice.jsx";
import {analyzePhrase, formatTime, lookupTranslations} from "./media.js";

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const MAX_PHRASE_LENGTH = 160; // AnalyzeRequest.word

function DictionarySources({sources}) {
  const label = t("Dictionary sources");
  return <details className="watch-dictionary-sources" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary").focus();
  }}>
    <summary aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
        strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.25"/>
      </svg>
    </summary>
    <div>
      <a href="https://freedictionaryapi.com/" target="_blank" rel="noopener noreferrer">FreeDictionaryAPI.com</a>
      <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>
      {sources.map(term => <a key={term} href={"https://en.wiktionary.org/wiki/" + encodeURIComponent(term.replaceAll(" ", "_"))}
        target="_blank" rel="noopener noreferrer" lang="en">Wiktionary · {term}</a>)}
    </div>
  </details>;
}

function Dictionary({lookup, retry, analyze}) {
  const options = lookup?.options;
  const groups = new Map();
  for (const {text, pos} of options || []) {
    if (!groups.has(pos)) groups.set(pos, []);
    groups.get(pos).push(text);
  }
  return <div className="watch-dictionary">
    <div className="watch-dictionary-heading">
      <span>{t("Translation options")}</span>
      {lookup?.sources?.length > 0 && <DictionarySources sources={lookup.sources}/>}
    </div>
    {!lookup ? <p role="status">{t("Looking up translations…")}</p>
      : lookup.error ? <div className="watch-ai-error">
        <p role="alert">{t(lookup.error)}</p>
        <button type="button" onClick={retry}>{t("Retry")}</button>
      </div>
      : !options.length ? <p role="status">{t("No Russian entry found. Try analyzing the context with AI.")}</p>
      : <div className="watch-variants" role="group" aria-label={t("Translation options")}>
        {Array.from(groups, ([pos, words]) => <div className="watch-variant-row" key={pos || "other"}>
          {pos && <small>{t(pos)}</small>}
          <div lang="ru">
            {words.map((text, index) => <React.Fragment key={text}>
              {index > 0 && ", "}{text === options[0].text ? <mark>{text}</mark> : text}
            </React.Fragment>)}
          </div>
        </div>)}
      </div>}
    <button type="button" className="watch-analyze" onClick={analyze}>
      {t("Analyze in context with AI")} <span aria-hidden="true">→</span>
    </button>
  </div>;
}

// Clamp to the nearest word, including gaps and the ends of wrapped lines.
function nearestWord(event) {
  let nearest;
  let bestY = Infinity, bestX = Infinity;
  for (const button of event.currentTarget.querySelectorAll("button")) {
    const rect = button.getBoundingClientRect();
    const dy = Math.max(rect.top - event.clientY, event.clientY - rect.bottom, 0);
    const dx = Math.max(rect.left - event.clientX, event.clientX - rect.right, 0);
    if (dy < bestY || (dy === bestY && dx < bestX)) {
      nearest = Number(button.dataset.part);
      bestY = dy;
      bestX = dx;
    }
  }
  return nearest;
}

function CaptionLine({text, onSelectionStart, onInspect}) {
  const [drag, setDrag] = useState(null);
  const parts = drag?.parts ?? captionParts(text);
  const pointerId = drag?.pointerId;

  useEffect(() => {
    if (pointerId == null) return;
    const cancel = () => setDrag(null);
    const onKey = event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", cancel);
    };
  }, [pointerId]);

  function startSelection(event) {
    if (!event.isPrimary || event.button !== 0 || !event.target.matches("button")) return;
    const start = Number(event.target.dataset.part);
    // Keep the gesture alive across gaps and wrapped subtitle lines.
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({pointerId: event.pointerId, parts, context: onSelectionStart(), start, end: start});
  }

  function moveSelection(event) {
    if (event.pointerId !== pointerId) return;
    const end = nearestWord(event);
    if (end !== drag.end) setDrag({...drag, end});
  }

  function finishSelection(event) {
    if (event.pointerId !== pointerId) return;
    setDrag(null);
    onInspect(selectedPhrase(parts, drag.start, drag.end), drag.context);
  }

  return <p id="watch-cue" onPointerDown={startSelection} onPointerMove={moveSelection}
    onTouchEnd={event => {
      // The result panel can appear under the finger before the browser synthesizes a click.
      if (event.cancelable && event.target.matches("button")) event.preventDefault();
    }}
    onPointerUp={finishSelection} onLostPointerCapture={() => setDrag(null)} onPointerCancel={() => setDrag(null)}>
    {parts.map((part, index) => {
      const selected = drag && index >= Math.min(drag.start, drag.end) && index <= Math.max(drag.start, drag.end);
      const className = selected ? "cue-selected" : undefined;
      return index % 2
        ? <button type="button" key={index} data-part={index} className={className}
          onClick={event => {
            // Pointer selections finish on release. Only keyboard/assistive clicks need this path.
            if (event.detail === 0) onInspect(part);
          }}>{part}</button>
        : <span key={index} className={className}>{part}</span>;
    })}
  </p>;
}

let entityDecoder = null;
function decodeHtmlEntities(raw) {
  if (!raw || !raw.includes("&")) return raw;
  entityDecoder ??= document.createElement("textarea");
  let value = raw;
  for (let pass = 0; pass < 2; pass += 1) {
    entityDecoder.innerHTML = value;
    const decoded = entityDecoder.value;
    if (decoded === value) break;
    value = decoded;
  }
  return value;
}

function cleanCueText(cueOrText) {
  if (!cueOrText) return "";
  let raw = "";
  if (typeof cueOrText === "string") {
    raw = cueOrText;
  } else if (typeof cueOrText.getCueAsHTML === "function") {
    raw = cueOrText.getCueAsHTML().textContent || "";
  } else if (typeof cueOrText.text === "string") {
    raw = cueOrText.text;
  }
  if (!raw) return "";
  // Decode entities first, strip WebVTT/HTML/ASS formatting tags, then decode any remaining entities.
  let cleaned = decodeHtmlEntities(raw)
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\/?(?:i|b|u|s|em|strong|font|span|c|v|ruby|rt|lang|br)\b[^>]*>/gi, match => (/^<br\b/i.test(match) ? "\n" : ""))
    .replace(/<\d{2}:\d{2}:\d{2}(?:\.\d{3})?>/g, "");
  cleaned = decodeHtmlEntities(cleaned)
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(line => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return cleaned;
}

let hlsModule;
let youtubeApiPromise = null;
function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (youtubeApiPromise) return youtubeApiPromise;
  youtubeApiPromise = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      resolve(window.YT);
    };
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.async = true;
    script.onerror = () => {
      youtubeApiPromise = null;
      reject(new Error("Could not load YouTube Player API"));
    };
    document.head.appendChild(script);
  });
  return youtubeApiPromise;
}

function parseVttTimestamp(raw) {
  const parts = raw.trim().replace(",", ".").split(":");
  if (parts.length === 3) return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return Number.NaN;
}

function parseVtt(content) {
  const blocks = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map(line => line.trim()).filter(Boolean);
    if (!lines.length || lines[0].startsWith("WEBVTT") || lines[0].startsWith("NOTE")) continue;
    const timingIndex = lines.findIndex(line => line.includes("-->"));
    if (timingIndex < 0) continue;
    const [startRaw, endRaw] = lines[timingIndex].split("-->");
    const startTime = parseVttTimestamp(startRaw);
    const endTime = parseVttTimestamp(endRaw.trim().split(/\s+/)[0]);
    if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) continue;
    const text = cleanCueText(lines.slice(timingIndex + 1).join("\n"));
    if (text) cues.push({startTime, endTime, text});
  }
  return cues;
}

function findCueAt(cues, time) {
  if (!cues?.length) return null;
  for (let i = 0; i < cues.length; i += 1) {
    if (time >= cues[i].startTime && time <= cues[i].endTime) return cues[i];
  }
  return null;
}

function IconPlay() {
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>;
}

function IconPause() {
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>;
}

function IconVolume({muted, volume}) {
  if (muted || volume === 0) {
    return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z"/>
    </svg>;
  }
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z"/>
  </svg>;
}

function IconCaptions() {
  return <svg viewBox="0 0 24 24" width="23" height="23" aria-hidden="true">
    <path fill="currentColor" d="M19 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm-8 7H9.5v-.5h-2v3h2V13H11v1a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1zm7 0h-1.5v-.5h-2v3h2V13H18v1a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1z"/>
  </svg>;
}

function IconSettings() {
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path fill="currentColor" d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.49-.42h-3.84a.5.5 0 0 0-.49.42l-.36 2.54c-.58.23-1.13.55-1.63.94l-2.39-.96a.5.5 0 0 0-.6.22L2.71 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32a.5.5 0 0 0 .6.22l2.39-.96c.5.39 1.05.71 1.63.94l.36 2.54a.5.5 0 0 0 .49.42h3.84a.5.5 0 0 0 .49-.42l.36-2.54c.58-.23 1.13-.55 1.63-.94l2.39.96a.5.5 0 0 0 .6-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/>
  </svg>;
}

function IconExpand({active}) {
  if (active) {
    return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path fill="currentColor" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/>
    </svg>;
  }
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/>
  </svg>;
}

function IconStar({filled}) {
  if (filled) {
    return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path fill="currentColor" d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>
    </svg>;
  }
  return <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path fill="currentColor" d="M22 9.24l-7.19-.62L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21 12 17.27 18.18 21l-1.63-7.03L22 9.24zM12 15.4l-3.76 2.27 1-4.28-3.32-2.88 4.38-.38L12 6.1l1.71 4.04 4.38.38-3.32 2.88 1 4.28L12 15.4z"/>
  </svg>;
}

export function Watch({preferences, change, route, profile, onEnrich, collections, saved, onToggleFilm, onAddVideo, onSelectCollection, onSave, onMoveWord, onRemove, onBack}) {
  const {film, details, media, back, label} = route;
  const source = media || film;
  const legacySource = "title:" + (source.originalTitle || source.title).toLowerCase();
  const sourceId = source.wordSourceId || (source.slug ? "catalog:" + source.slug : legacySource);
  const isYouTube = Boolean(media?.youtube_id);
  // Direct links and YouTube do not need the HLS engine.
  const Hls = media?.hls ? React.use(hlsModule ??= import("hls.js")).default : null;
  const player = useRef(null);
  const ytContainer = useRef(null);
  const ytPlayer = useRef(null);
  const screen = useRef(null);
  const heading = useRef(null);
  const hlsRef = useRef(null);
  const initialAudioSelected = useRef(false);
  const trackRefs = useRef({});
  const lastMainId = useRef(null);
  const hideTimer = useRef(null);

  const [cue, setCue] = useState(null);
  const [translationCueText, setTranslationCueText] = useState("");
  const [ytCuesById, setYtCuesById] = useState({});
  const [mainId, setMainId] = useState(null);
  const [translationId, setTranslationId] = useState(null);
  const [audioTracks, setAudioTracks] = useState([]);
  const [audioIndex, setAudioIndex] = useState(0);
  const [qualityLevels, setQualityLevels] = useState([]);
  const [qualityIndex, setQualityIndex] = useState(-1);
  const [sourceResolution, setSourceResolution] = useState("");
  const [nativeAudioSupported, setNativeAudioSupported] = useState(false);

  const [activeWord, setActiveWord] = useState(null);
  const inspecting = activeWord && !activeWord.id;
  const phraseTooLong = inspecting && Array.from(activeWord.word).length > MAX_PHRASE_LENGTH;
  const [analysisRequested, setAnalysisRequested] = useState(false);
  const showDictionary = inspecting && !analysisRequested && !phraseTooLong;
  const [lookup, setLookup] = useState(null);
  const [aiState, setAiState] = useState({loading: false, data: null, error: ""});
  const [retryKey, setRetryKey] = useState(0);
  const playback = React.useContext(Playback);
  const {size: captionSize, background: captionBackground, pauseOnWordClick} = preferences;
  const setCaptionSize = size => change({size});
  const setCaptionBackground = background => change({background});
  const setPauseOnWordClick = value => change({pauseOnWordClick: value});
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openMenu, setOpenMenu] = useState(null); // null | "settings" | "cc"
  const [settingsTab, setSettingsTab] = useState("main");

  const resumePoint = playback.get(film).position / 1000;
  const [started, setStarted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [failed, setFailed] = useState(false);
  const inlinePanelOpen = useRef(false);

  // Inline captions and translation share the scrollable page on portrait phones.
  useEffect(() => {
    if (isFullscreen || !matchMedia("(max-width: 740px) and (orientation: portrait)").matches) {
      inlinePanelOpen.current = false;
      return;
    }
    const panel = screen.current.querySelector(".watch-word-panel, .watch-popover");
    if (panel) {
      panel.scrollIntoView({block: "nearest"});
    } else if (inlinePanelOpen.current) {
      screen.current.scrollIntoView({block: "nearest"});
    }
    inlinePanelOpen.current = Boolean(panel);
  }, [activeWord, lookup, analysisRequested, openMenu, isFullscreen]);

  const subtitles = media?.subtitles || Object.entries(media?.tracks || {}).map(([lang, url]) => ({
    id: lang, lang, label: lang === "en" ? t("English") : lang === "ru" ? t("Russian") : lang, url
  }));
  const notes = collections.words.filter(note => note.sourceId === sourceId || route.linkedSources?.includes(note.sourceId) ||
    (source.slug && note.sourceId === legacySource));
  const savedActiveNote = activeWord
    ? notes.find(note => note.word.toLowerCase() === activeWord.word.toLowerCase() && Math.abs(note.time - activeWord.time) < 0.5)
    : null;
  const text = cleanCueText(cue);
  const metadata = [details?.genres?.length ? details.genres.map(t).join(" · ") : t(details?.genre), details?.years || details?.year, details?.seasons && details.seasons + " " + t("seasons")];
  const currentSubtitle = subtitles.find(track => track.id === mainId);
  const currentTranslation = subtitles.find(track => track.id === translationId);
  const audioOptions = audioTracks.length ? audioTracks.map((track, index) => ({
    id: index, label: media?.audio?.[index]?.label || track.name || track.lang || "Track " + (index + 1)
  })) : (media?.audio || []).map((track, index) => ({
    id: index, label: track.label || track.lang || "Track " + (index + 1)
  }));
  const canChooseAudio = !isYouTube && audioOptions.length > 0 && (Boolean(hlsRef.current) || nativeAudioSupported);
  const progressId = source.slug || film.slug || source.id || film.id || film.image || sourceId;
  const progressKey = film.image || film.id;
  const finished = useRef(false);
  const lastTime = useRef(0);
  function persist(time) {
    if (!finished.current && time > 0) playback.save(film, time);
  }
  function complete() {
    finished.current = true;
    lastTime.current = 0;
    playback.save(film, 0, true);
  }
  useEffect(() => {
    const flush = () => persist(ytPlayer.current?.getCurrentTime?.() || player.current?.currentTime || lastTime.current);
    const visibility = () => { if (document.hidden) flush(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", flush);
    return () => {
      flush();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [media]);
  useEffect(() => {
    if (!openMenu) return;
    const dismiss = event => {
      if (!event.target.closest(".watch-popover, .watch-controls-right, #watch-video, .watch-click-shield")) setOpenMenu(null);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [openMenu]);

  useEffect(() => { heading.current.focus({preventScroll: true}); }, []);

  // HTML5 / HLS video initialization
  useEffect(() => {
    setFailed(false);
    setStarted(false);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(media?.duration || 0);
    setAudioTracks([]);
    setAudioIndex(0);
    setQualityLevels([]);
    setQualityIndex(-1);
    setSourceResolution("");
    setActiveWord(null);
    setOpenMenu(null);
    setSettingsTab("main");
    initialAudioSelected.current = false;
    setNativeAudioSupported(false);

    if (isYouTube) return;
    const video = player.current;
    if (!media?.hls || !video) return;

    if (Hls.isSupported()) {
      const hls = new Hls();
      hlsRef.current = hls;
      hls.loadSource(media.hls);
      hls.attachMedia(video);
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        setAudioTracks(hls.audioTracks);
        if (!initialAudioSelected.current && hls.audioTracks.length) {
          const preferred = media.audio?.findIndex(track => track.default) ?? -1;
          const index = preferred >= 0 ? preferred : 0;
          hls.audioTrack = index;
          initialAudioSelected.current = true;
          setAudioIndex(index);
        } else {
          setAudioIndex(hls.audioTrack);
        }
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_event, data) => setAudioIndex(data.id));
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setQualityLevels(hls.levels.map((level, index) => ({
          index,
          height: level.height,
          width: level.width,
          bitrate: level.bitrate
        })).sort((a, b) => b.height - a.height));
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) setFailed(true);
      });
      return () => {
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    }

    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = media.hls;
      const readNativeTracks = () => {
        const tracks = video.audioTracks;
        setNativeAudioSupported(Boolean(tracks && tracks.length));
        if (tracks?.length) {
          setAudioTracks(Array.from(tracks, track => ({name: track.label, lang: track.language})));
          const active = Array.from(tracks).findIndex(track => track.enabled);
          if (active >= 0) setAudioIndex(active);
        }
      };
      video.addEventListener("loadedmetadata", readNativeTracks);
      video.audioTracks?.addEventListener?.("addtrack", readNativeTracks);
      video.audioTracks?.addEventListener?.("change", readNativeTracks);
      return () => {
        video.removeEventListener("loadedmetadata", readNativeTracks);
        video.audioTracks?.removeEventListener?.("addtrack", readNativeTracks);
        video.audioTracks?.removeEventListener?.("change", readNativeTracks);
        video.removeAttribute("src");
        video.load();
      };
    }

    setFailed(true);
  }, [media, isYouTube]);

  // YouTube IFrame Player initialization
  useEffect(() => {
    if (!isYouTube || !media?.youtube_id) return;
    let cancelled = false;
    let pollTimer = null;

    loadYouTubeApi().then(YT => {
      if (cancelled || !ytContainer.current) return;
      const host = document.createElement("div");
      ytContainer.current.innerHTML = "";
      ytContainer.current.appendChild(host);
      const instance = new YT.Player(host, {
        videoId: media.youtube_id,
        width: "100%",
        height: "100%",
        playerVars: {
          controls: 0,
          disablekb: 1,
          modestbranding: 1,
          rel: 0,
          iv_load_policy: 3,
          cc_load_policy: 0,
          playsinline: 1,
          origin: location.origin
        },
        events: {
          onReady: event => {
            if (cancelled) return;
            ytPlayer.current = event.target;
            const dur = event.target.getDuration?.() || media.duration || 0;
            if (dur > 0) setDuration(dur);
            setVolume((event.target.getVolume?.() ?? 100) / 100);
            setMuted(Boolean(event.target.isMuted?.()));
            try {
              const jumpTo = Number(sessionStorage.getItem("recue-watch-seek:" + progressId) ?? NaN);
              if (Number.isFinite(jumpTo) && jumpTo >= 0) {
                sessionStorage.removeItem("recue-watch-seek:" + progressId);
                event.target.seekTo?.(jumpTo, true);
                event.target.playVideo?.();
                return;
              }
            } catch {}
          },
          onStateChange: event => {
            if (cancelled) return;
            const state = event.data;
            if (state === YT.PlayerState.PLAYING) {
              finished.current = false;
              setStarted(true);
              setPlaying(true);
            } else if (state === YT.PlayerState.PAUSED) {
              setPlaying(false);
              const t = event.target.getCurrentTime?.() || 0;
              persist(t);
            } else if (state === YT.PlayerState.ENDED) {
              setPlaying(false);
              complete();
            }
          },
          onError: () => {
            if (!cancelled) setFailed(true);
          }
        }
      });
      ytPlayer.current = instance;

      let lastSaved = 0;
      pollTimer = setInterval(() => {
        const yt = ytPlayer.current;
        if (!yt || typeof yt.getCurrentTime !== "function") return;
        const t = yt.getCurrentTime();
        const dur = yt.getDuration?.() || 0;
        if (Number.isFinite(t)) { lastTime.current = t; setCurrentTime(t); }
        if (Number.isFinite(dur) && dur > 0) setDuration(dur);
        const now = Date.now();
        if (t > 1 && now - lastSaved > 5000) {
          lastSaved = now;
          persist(t);
        }
      }, 120);
    }).catch(() => {
      if (!cancelled) setFailed(true);
    });

    return () => {
      cancelled = true;
      if (pollTimer) clearInterval(pollTimer);
      try {
        const t = ytPlayer.current?.getCurrentTime?.();
        persist(t);
      } catch {}
      try { ytPlayer.current?.destroy?.(); } catch {}
      ytPlayer.current = null;
    };
  }, [isYouTube, media, progressKey]);

  // Fetch & parse WebVTT tracks for YouTube playback
  useEffect(() => {
    if (!isYouTube || !subtitles.length) {
      setYtCuesById({});
      return;
    }
    let cancelled = false;
    Promise.all(subtitles.map(async track => {
      try {
        const response = await fetch(track.url, {credentials: "same-origin"});
        if (!response.ok) return [track.id, []];
        return [track.id, parseVtt(await response.text())];
      } catch {
        return [track.id, []];
      }
    })).then(entries => {
      if (!cancelled) setYtCuesById(Object.fromEntries(entries));
    });
    return () => { cancelled = true; };
  }, [isYouTube, media]);

  // Sync active subtitle cue for YouTube playback
  useEffect(() => {
    if (!isYouTube) return;
    const mainCues = mainId ? ytCuesById[mainId] : null;
    const transCues = translationId ? ytCuesById[translationId] : null;
    setCue(findCueAt(mainCues, currentTime));
    setTranslationCueText(findCueAt(transCues, currentTime)?.text || "");
  }, [isYouTube, ytCuesById, mainId, translationId, currentTime]);

  // HTML5 video playback state + progress persistence
  useEffect(() => {
    if (isYouTube) return;
    const video = player.current;
    if (!video || !media) return;
    let lastSaved = 0;
    const readProgress = () => {
      if (!video.readyState) return;
      if (Number.isFinite(video.duration)) setDuration(video.duration);
      try {
        const jumpTo = Number(sessionStorage.getItem("recue-watch-seek:" + progressId) ?? NaN);
        if (Number.isFinite(jumpTo) && jumpTo >= 0) {
          sessionStorage.removeItem("recue-watch-seek:" + progressId);
          video.currentTime = jumpTo;
          video.play().catch(() => {});

          return;
        }
      } catch {}
    };
    const saveProgress = (force = false) => {
      if (Number.isFinite(video.currentTime)) { lastTime.current = video.currentTime; setCurrentTime(video.currentTime); }
      if (!Number.isFinite(video.currentTime) || video.currentTime < 1 || video.ended) return;
      const now = Date.now();
      if (!force && now - lastSaved < 5000) return;
      lastSaved = now;
      persist(video.currentTime);
    };
    const updateTime = () => saveProgress();
    const saveProgressNow = () => saveProgress(true);
    const onPlay = () => { finished.current = false; setPlaying(true); setStarted(true); };
    const onPause = () => { setPlaying(false); saveProgress(true); };
    const onVolume = () => { setVolume(video.volume); setMuted(video.muted); };
    const onRate = () => setPlaybackRate(video.playbackRate);
    const handleEnded = () => {
      setPlaying(false);
      complete();
    };
    video.addEventListener("loadedmetadata", readProgress);
    video.addEventListener("durationchange", readProgress);
    video.addEventListener("timeupdate", updateTime);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("seeked", saveProgressNow);
    video.addEventListener("volumechange", onVolume);
    video.addEventListener("ratechange", onRate);
    video.addEventListener("ended", handleEnded);

    readProgress();
    return () => {
      saveProgress(true);
      video.removeEventListener("loadedmetadata", readProgress);
      video.removeEventListener("durationchange", readProgress);
      video.removeEventListener("timeupdate", updateTime);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeked", saveProgressNow);
      video.removeEventListener("volumechange", onVolume);
      video.removeEventListener("ratechange", onRate);
      video.removeEventListener("ended", handleEnded);

    };
  }, [media, progressKey, isYouTube]);

  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement === screen.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  // Default subtitle selection when media changes
  useEffect(() => {
    const preferred = profile.subtitleLanguage && (subtitles.find(track => track.lang === profile.subtitleLanguage) || subtitles[0]);
    const translation = subtitles.find(track => track.lang === "ru" && track.id !== preferred?.id);
    setMainId(preferred?.id || null);
    lastMainId.current = preferred?.id || null;
    setTranslationId(preferred && translation?.id || null);
    setCue(null);
    setTranslationCueText("");
  }, [media]);

  // HTML5 <track> cue synchronization
  useEffect(() => {
    if (isYouTube) return;
    for (const track of subtitles) {
      const textTrack = trackRefs.current[track.id]?.track;
      if (textTrack) {
        textTrack.mode = track.id === mainId || track.id === translationId ? "hidden" : "disabled";
      }
    }
    const activeTrack = trackRefs.current[mainId]?.track;
    const transTrack = trackRefs.current[translationId]?.track;
    if (!activeTrack) {
      setCue(null);
      return;
    }
    const updateMain = () => setCue(activeTrack.activeCues?.[0] || null);
    const updateTrans = () => setTranslationCueText(cleanCueText(transTrack?.activeCues?.[0]));
    activeTrack.addEventListener("cuechange", updateMain);
    transTrack?.addEventListener("cuechange", updateTrans);
    updateMain();
    updateTrans();
    return () => {
      activeTrack.removeEventListener("cuechange", updateMain);
      transTrack?.removeEventListener("cuechange", updateTrans);
    };
  }, [media, mainId, translationId, isYouTube]);

  // Auto-hide controls during playback when mouse is idle
  function revealControls() {
    setControlsVisible(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      setControlsVisible(false);
    }, 2800);
  }

  useEffect(() => {
    if (!playing || openMenu || inspecting) {
      clearTimeout(hideTimer.current);
      setControlsVisible(true);
    } else {
      revealControls();
    }
    return () => clearTimeout(hideTimer.current);
  }, [playing, openMenu, inspecting]);

  // Keyboard shortcuts: Space (play/pause), Left/Right arrows (-/+10s), Escape (close menus)
  useEffect(() => {
    const onKey = event => {
      if (event.defaultPrevented || event.target.closest?.("dialog, header")) return;
      if (event.key === "Escape") {
        if (openMenu) setOpenMenu(null);
        else if (activeWord) setActiveWord(null);
        else if (!document.fullscreenElement) setIsFullscreen(false);
        return;
      }
      if (!media || failed || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
      }
      if (event.code === "Space" || event.key === " ") {
        if (target instanceof HTMLElement && target.closest("a, summary, .watch-word-panel button, .note-detail button")) return;
        event.preventDefault();
        togglePlay();
        revealControls();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        const now = isYouTube ? (ytPlayer.current?.getCurrentTime?.() ?? currentTime) : (player.current?.currentTime ?? currentTime);
        seekTo(now - 10);
        revealControls();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        const now = isYouTube ? (ytPlayer.current?.getCurrentTime?.() ?? currentTime) : (player.current?.currentTime ?? currentTime);
        seekTo(now + 10);
        revealControls();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openMenu, activeWord, media, failed, playing, isYouTube, currentTime, duration]);

  function playMedia() {
    if (isYouTube) ytPlayer.current?.playVideo?.();
    else player.current?.play().catch(() => {});
  }

  function pauseMedia() {
    if (isYouTube) ytPlayer.current?.pauseVideo?.();
    else player.current?.pause();
  }

  function togglePlay() {
    if (playing) pauseMedia();
    else playMedia();
  }

  function seekTo(seconds) {
    const clamped = Math.max(0, Math.min(duration || seconds, seconds));
    setCurrentTime(clamped);
    if (isYouTube) ytPlayer.current?.seekTo?.(clamped, true);
    else if (player.current) player.current.currentTime = clamped;
  }

  function changeVolume(nextVolume) {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setVolume(clamped);
    setMuted(clamped === 0);
    if (isYouTube) {
      if (clamped === 0) ytPlayer.current?.mute?.();
      else {
        ytPlayer.current?.unMute?.();
        ytPlayer.current?.setVolume?.(Math.round(clamped * 100));
      }
    } else if (player.current) {
      player.current.volume = clamped;
      player.current.muted = clamped === 0;
    }
  }

  function toggleMute() {
    const nextMuted = !muted;
    setMuted(nextMuted);
    if (isYouTube) {
      if (nextMuted) ytPlayer.current?.mute?.();
      else ytPlayer.current?.unMute?.();
    } else if (player.current) {
      player.current.muted = nextMuted;
    }
  }

  function changeSpeed(rate) {
    setPlaybackRate(rate);
    if (isYouTube) ytPlayer.current?.setPlaybackRate?.(rate);
    else if (player.current) player.current.playbackRate = rate;
  }

  function changeAudio(index) {
    setAudioIndex(index);
    const hls = hlsRef.current;
    if (hls) {
      hls.audioTrack = index;
      return;
    }
    const tracks = player.current?.audioTracks;
    if (tracks?.length) {
      for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
        tracks[trackIndex].enabled = trackIndex === index;
      }
    }
  }

  function changeQuality(index) {
    setQualityIndex(index);
    const hls = hlsRef.current;
    if (hls) hls.currentLevel = index;
  }

  function selectMainSubtitle(id) {
    setMainId(id);
    if (id) lastMainId.current = id;
    if (id && translationId === id) setTranslationId(null);
  }

  function toggleCaptions() {
    if (!subtitles.length) return;
    if (mainId) {
      lastMainId.current = mainId;
      setMainId(null);
    } else {
      const target = subtitles.find(t => t.id === lastMainId.current) || subtitles.find(t => t.lang === "en") || subtitles[0];
      if (target) setMainId(target.id);
    }
  }

  async function toggleFullscreen() {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    } else if (isFullscreen) {
      setIsFullscreen(false);
    } else {
      // Preserve interactive captions when the browser cannot fullscreen a container.
      try {
        await screen.current.requestFullscreen();
      } catch {
        setIsFullscreen(true);
      }
    }
  }

  function continueWatching() {
    if (!(resumePoint > 0)) return;
    seekTo(resumePoint);
    playMedia();
  }

  function beginSelection() {
    if (pauseOnWordClick) pauseMedia();
    const time = cue?.startTime ?? currentTime;
    const cues = isYouTube ? ytCuesById[mainId] : trackRefs.current[mainId]?.track.cues;
    const hints = dialogueHints(cues, cue, cleanCueText);
    const caption = isYouTube
      ? translationCueText
      : (cleanCueText(trackRefs.current[translationId]?.track.activeCues?.[0]) || translationCueText);
    return {time, context: text, caption, hints};
  }

  function openWordInspector(word, snapshot = beginSelection()) {
    const trimmed = word.trim();
    if (!trimmed) return;
    setOpenMenu(null);
    selectTranslationMode(preferences.autoAnalyze);
    setActiveWord({word: trimmed, ...snapshot});
  }

  function selectTranslationMode(analyze) {
    setAnalysisRequested(analyze);
    setRetryKey(0);
    setLookup(null);
    setAiState({loading: analyze, data: null, error: ""});
  }

  useEffect(() => {
    if (!showDictionary) return;
    const controller = new AbortController();
    setLookup(null);
    lookupTranslations({word: activeWord.word, caption: activeWord.caption, signal: controller.signal}).then(result => {
      if (!controller.signal.aborted) setLookup(result);
    }).catch(error => {
      if (!controller.signal.aborted) {
        setLookup({error: error.name === "Error" ? error.message : "Translation unavailable."});
      }
    });
    return () => controller.abort();
  }, [activeWord, showDictionary, retryKey]);

  // Keep an in-flight analysis alive if the user starred the word before it finished.
  const pendingAnalysis = useRef(null);
  useEffect(() => {
    if (!analysisRequested || !activeWord?.word || phraseTooLong) {
      setAiState({loading: false, data: null, error: ""});
      return;
    }
    const controller = new AbortController();
    const job = {savedId: savedActiveNote?.id};
    pendingAnalysis.current = job;
    setAiState({loading: true, data: null, error: ""});
    analyzePhrase({
      word: activeWord.word,
      context: activeWord.context || activeWord.word,
      ...activeWord.hints,
      targetLanguage: "ru",
      force: retryKey > 0,
      signal: controller.signal
    }).then(data => {
      if (controller.signal.aborted) return;
      if (job.savedId && (!savedActiveNote ||
        (!savedActiveNote.translationTerm && data.translation) ||
        (!savedActiveNote.translation && data.context_translation) ||
        (!savedActiveNote.transcription && data.transcription) ||
        (!savedActiveNote.examples && data.example))) {
        onEnrich(job.savedId, data, savedActiveNote ? undefined : activeWord.caption);
      }
      if (pendingAnalysis.current === job) setAiState({loading: false, data, error: ""});
    }).catch(error => {
      if (error.name === "AbortError" || controller.signal.aborted || pendingAnalysis.current !== job) return;
      setAiState({loading: false, data: null, error: error.message || "Не удалось разобрать слово."});
    });
    return () => {
      pendingAnalysis.current = null;
      if (!job.savedId) controller.abort();
    };
  }, [activeWord, analysisRequested, retryKey, phraseTooLong]);

  const dictionaryTerm = lookup?.options?.[0]?.text || "";

  function toggleStarActiveWord() {
    if (!activeWord) return;
    if (savedActiveNote) {
      onRemove(savedActiveNote.id);
      return;
    }
    const id = crypto.randomUUID();
    if (pendingAnalysis.current) pendingAnalysis.current.savedId = id;
    onSave(route.wordLibrary || source, sourceId, {
      id,
      word: activeWord.word.toLowerCase(),
      transcription: ipa || "",
      examples: aiState.data?.example || "",
      time: activeWord.time,
      context: activeWord.context,
      translation: aiState.data?.context_translation || activeWord.caption || "",
      translationTerm: (showDictionary ? dictionaryTerm : aiState.data?.translation || "").slice(0, 160)
    });
  }

  function handleVideoScreenClick(event) {
    if (inspecting || openMenu) {
      setActiveWord(null);
      setOpenMenu(null);
      return;
    }
    if (playing && !controlsVisible && event.nativeEvent.pointerType === "touch" &&
        (isFullscreen || !matchMedia("(max-width: 740px) and (orientation: portrait)").matches)) {
      revealControls();
      return;
    }
    if (media && !failed) togglePlay();
  }

  const term = aiState.data?.translation || activeWord?.translationTerm || savedActiveNote?.translationTerm;
  const ipa = activeWord?.transcription || aiState.data?.transcription || savedActiveNote?.transcription || lookup?.transcription;
  const translated = aiState.data?.context_translation || activeWord?.translation || savedActiveNote?.translation || activeWord?.caption;
  const examples = activeWord?.examples || aiState.data?.example || savedActiveNote?.examples;
  const currentQualityLabel = qualityIndex === -1
    ? t("Auto")
    : (qualityLevels.find(level => level.index === qualityIndex)?.height + "p" || t("Auto"));
  const currentAudioLabel = audioOptions[audioIndex]?.label || t("Default");
  const showControlsBar = Boolean(media) && !failed && (controlsVisible || !playing || Boolean(openMenu));

  return <main id="watch-page" aria-labelledby="watch-title">
    <div className="watch-breadcrumb"><a id="watch-back" href={back} onClick={event => {
      if (onBack) {
        event.preventDefault();
        onBack(back);
      }
    }}>{t(label)}</a><span id="watch-crumb">{film.title}</span></div>
    <div className="watch-layout">
      <section aria-labelledby="watch-title">
        <div className="watch-heading">
          <h1 id="watch-title" ref={heading} tabIndex={-1}>{film.title}</h1>
          <div id="watch-meta">{metadata.filter(Boolean).map(item => <span key={item} className="watch-tag">{item}</span>)}
            {details?.level && <span className="badge">{details.level}</span>}
          </div>
        </div>
        <div
          className={"watch-screen" + (isFullscreen ? " is-fullscreen" : "") + (showControlsBar ? " controls-visible" : "")}
          ref={screen}
          onPointerMove={event => { if (event.pointerType === "mouse") revealControls(); }}
          onPointerLeave={event => {
            if (event.pointerType !== "mouse") return;
            setOpenMenu(null);
            if (playing && !inspecting) setControlsVisible(false);
          }}
          style={{
            "--watch-caption-scale": captionSize / 100,
            "--watch-caption-size": `${captionSize}%`,
            "--watch-caption-bg": captionBackground === "clear" ? "transparent" : captionBackground === "black" ? "#000" : "#000b"
          }}
        >
          {isYouTube ? <>
            <div ref={ytContainer} className="watch-youtube-frame" aria-label={t("YouTube video player")}/>
            <div className="watch-click-shield" onClick={handleVideoScreenClick} onDoubleClick={toggleFullscreen}/>
          </> : <video
            id="watch-video"
            ref={player}
            playsInline
            preload="metadata"
            aria-label={t("Video player")}
            src={media?.hls ? undefined : media?.url}
            onClick={handleVideoScreenClick}
            onDoubleClick={toggleFullscreen}
            onLoadedMetadata={event => setSourceResolution(`${event.currentTarget.videoHeight}p`)}
            onError={event => { if (event.target === player.current) setFailed(true); }}
          >
            {subtitles.map(track => <track key={track.id} ref={element => {
              if (element) trackRefs.current[track.id] = element;
              else delete trackRefs.current[track.id];
            }} kind="subtitles" label={t(track.label)} srcLang={track.lang} src={track.url}/>)}
          </video>}

          {currentSubtitle && mainId && <div id="watch-caption-overlay" aria-live="off">
            <CaptionLine key={mainId} text={text} onSelectionStart={beginSelection} onInspect={openWordInspector}/>
          </div>}

          <button type="button" id="watch-play" aria-label={t("Play")} hidden={!media || playing || failed || Boolean(inspecting || openMenu)} onClick={event => {
            event.stopPropagation();
            playMedia();
          }}/>

          {playing && <div className="play-pulse" aria-hidden="true"><IconPlay/></div>}
          {!started && !playing && !inspecting && !openMenu && media && !failed && resumePoint > 0 &&
            <button type="button" id="watch-resume" onClick={continueWatching}>{t("Continue from")} {formatTime(resumePoint)}</button>}

          {inspecting && <aside className="watch-word-panel" aria-label={t("Selected word details")} onClick={event => event.stopPropagation()}>
            <div className="watch-word-header">
              <h2>{activeWord.word.toLowerCase()} <small className="ipa">{ipa}</small></h2>
              <button
                type="button"
                className={"watch-word-star" + (savedActiveNote ? " is-saved" : "")}
                hidden={phraseTooLong}
                disabled={showDictionary && !savedActiveNote && !dictionaryTerm}
                aria-pressed={Boolean(savedActiveNote)}
                aria-label={savedActiveNote ? t("Remove from collection") : t("Add to collection")}
                title={savedActiveNote ? t("Remove from collection") : t("Add to collection")}
                onClick={toggleStarActiveWord}
              >
                <IconStar filled={Boolean(savedActiveNote)}/>
              </button>
              <button type="button" className="watch-word-close" aria-label={t("Close word details")} onClick={() => setActiveWord(null)}>×</button>
            </div>
            {phraseTooLong && <p role="alert">{t("Select a shorter phrase (up to 160 characters).")}</p>}
            {showDictionary && <Dictionary lookup={lookup} retry={() => setRetryKey(value => value + 1)}
              analyze={() => selectTranslationMode(true)}/>}
            {analysisRequested && !phraseTooLong && <>
              <div className="watch-ai-box">
                {aiState.loading && <p className="watch-ai-status" role="status">{t("Analyzing context…")}</p>}
                {aiState.error && <div className="watch-ai-error">
                  <p role="alert">{aiState.error}</p>
                  <button type="button" onClick={() => setRetryKey(value => value + 1)}>{t("Retry")}</button>
                </div>}
                {term && <p className="watch-ai-translation" lang="ru">{term}</p>}
              </div>
              <div className="watch-context-heading">
                <p className="watch-word-label">{t("Context")}</p>
                {aiState.data && <button type="button" onClick={() => setRetryKey(value => value + 1)}>
                  {t("Translate again")}
                </button>}
              </div>
              <p className="watch-word-context"><ContextText text={activeWord.context} term={activeWord.word}/></p>
              {translated && <p className="watch-word-context" lang="ru"><ContextText text={translated} term={term}/></p>}
              {examples && <><p className="watch-word-label">{t("Examples")}</p>
                <p className="examples"><ContextText text={examples} term={activeWord.word}/></p></>}
              {aiState.data?.explanation && <p className="watch-ai-text">{aiState.data.explanation}</p>}
              <button type="button" className="watch-back-to-options" onClick={() => selectTranslationMode(false)}>
                <span aria-hidden="true">← </span>{t("Translation options")}
              </button>
            </>}
            <button type="button" className="watch-word-time" onClick={() => {
              setActiveWord(null);
              seekTo(activeWord.time);
              playMedia();
            }}>{t("Go to")} {formatTime(activeWord.time)}</button>
          </aside>}

          {media && !failed && openMenu === "cc" && <div className="watch-popover watch-cc-popover" role="menu" aria-label={t("Subtitle settings")} onClick={event => event.stopPropagation()}>
            <div className="watch-popover-title">{t("Subtitles")}</div>
            <button type="button" className="watch-popover-item" aria-pressed={!mainId} onClick={() => { selectMainSubtitle(null); setOpenMenu(null); }}>{t("Off")}</button>
            {subtitles.map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === mainId} onClick={() => {
              selectMainSubtitle(track.id);
              setOpenMenu(null);
            }}>{t(track.label)}</button>)}
            {subtitles.length > 1 && <>
              <div className="watch-popover-divider"/>
              <div className="watch-popover-title">{t("Translation")}</div>
              <button type="button" className="watch-popover-item" aria-pressed={!translationId} onClick={() => { setTranslationId(null); setOpenMenu(null); }}>{t("Off")}</button>
              {subtitles.filter(track => track.id !== mainId).map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === translationId} onClick={() => { setTranslationId(track.id); setOpenMenu(null); }}>{t(track.label)}</button>)}
            </>}
          </div>}

          {media && !failed && openMenu === "settings" && <div className="watch-popover watch-settings-popover" role="menu" aria-label={t("Video settings")} onClick={event => event.stopPropagation()}>
            {settingsTab === "main" && <>
              {canChooseAudio && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("audio")}>
                <span>{t("Audio")}</span><span className="watch-popover-value">{currentAudioLabel} ›</span>
              </button>}
              {subtitles.length > 0 && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("subtitles")}>
                <span>{t("Subtitles")}</span><span className="watch-popover-value">{t(currentSubtitle?.label) || t("Off")} ›</span>
              </button>}
              {subtitles.length > 1 && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("translation")}>
                <span>{t("Translation")}</span><span className="watch-popover-value">{t(currentTranslation?.label) || t("Off")} ›</span>
              </button>}
              {!isYouTube && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("quality")}>
                <span>{t("Quality")}</span><span className="watch-popover-value">{qualityLevels.length ? currentQualityLabel : (sourceResolution || t("Original"))} ›</span>
              </button>}
              <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("speed")}>
                <span>{t("Speed")}</span><span className="watch-popover-value">{playbackRate === 1 ? t("Normal") : playbackRate + "x"} ›</span>
              </button>
              <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("cc-style")}>
                <span>{t("Subtitle style")}</span><span className="watch-popover-value">{captionSize}% ›</span>
              </button>
              <label className="watch-popover-toggle">
                <span>{t("Pause when selecting a word or phrase")}</span>
                <input type="checkbox" checked={pauseOnWordClick} onChange={event => setPauseOnWordClick(event.target.checked)}/>
              </label>
              <label className="watch-popover-toggle">
                <span>{t("Analyze in context with AI immediately")}</span>
                <input type="checkbox" checked={preferences.autoAnalyze}
                  onChange={event => change({autoAnalyze: event.target.checked})}/>
              </label>
            </>}

            {settingsTab === "audio" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>{t("‹ Audio")}</button>
              {audioOptions.map((track, index) => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={audioIndex === index} onClick={() => {
                changeAudio(index);
                setOpenMenu(null);
              }}>{t(track.label)}</button>)}
            </>}

            {settingsTab === "subtitles" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>{t("‹ Subtitles")}</button>
              <button type="button" className="watch-popover-item" aria-pressed={!mainId} onClick={() => { selectMainSubtitle(null); setOpenMenu(null); }}>{t("Off")}</button>
              {subtitles.map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === mainId} onClick={() => {
                selectMainSubtitle(track.id);
                setOpenMenu(null);
              }}>{t(track.label)}</button>)}
            </>}

            {settingsTab === "translation" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>{t("‹ Translation")}</button>
              <button type="button" className="watch-popover-item" aria-pressed={!translationId} onClick={() => { setTranslationId(null); setOpenMenu(null); }}>{t("Off")}</button>
              {subtitles.filter(track => track.id !== mainId).map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === translationId} onClick={() => {
                setTranslationId(track.id);
                setOpenMenu(null);
              }}>{t(track.label)}</button>)}
            </>}

            {settingsTab === "quality" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>{t("‹ Quality")}</button>
              <button type="button" className="watch-popover-item" aria-pressed={qualityIndex === -1} onClick={() => { changeQuality(-1); setOpenMenu(null); }}>{t("Auto")}</button>
              {qualityLevels.map(level => <button type="button" key={level.index} className="watch-popover-item" aria-pressed={qualityIndex === level.index} onClick={() => {
                changeQuality(level.index);
                setOpenMenu(null);
              }}>
                {level.height}p{level.bitrate ? ` · ${Math.round(level.bitrate / 1000)} kbps` : ""}
              </button>)}
              {!qualityLevels.length && <button type="button" className="watch-popover-item" disabled>
                {sourceResolution ? `Original · ${sourceResolution}` : t("Original source")}
              </button>}
            </>}

            {settingsTab === "speed" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>{t("‹ Speed")}</button>
              {SPEED_OPTIONS.map(rate => <button type="button" key={rate} className="watch-popover-item" aria-pressed={playbackRate === rate} onClick={() => {
                changeSpeed(rate);
                setOpenMenu(null);
              }}>{rate === 1 ? t("Normal") : rate + "x"}</button>)}
            </>}

            {settingsTab === "cc-style" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>{t("‹ Subtitle style")}</button>
              <div className="watch-caption-settings">
                <label htmlFor="watch-caption-size">{t("Size")} <output>{captionSize}%</output></label>
                <input id="watch-caption-size" type="range" min="75" max="160" step="5" value={captionSize} onChange={event => setCaptionSize(Number(event.target.value))}/>
                <label htmlFor="watch-caption-background">{t("Background")}</label>
                <select id="watch-caption-background" value={captionBackground} onChange={event => setCaptionBackground(event.target.value)}>
                  <option value="dark">{t("Dark")}</option>
                  <option value="black">{t("Black")}</option>
                  <option value="clear">{t("Transparent")}</option>
                </select>
              </div>
            </>}
          </div>}

          {media && !failed && <div className="watch-controls" onClick={event => event.stopPropagation()}>
            <input
              type="range"
              className="watch-timeline"
              aria-label={t("Seek video")}
              min="0"
              max={duration || 100}
              step="0.1"
              value={Math.min(currentTime, duration || 100)}
              onChange={event => seekTo(Number(event.target.value))}
            />
            <div className="watch-controls-row">
              <div className="watch-controls-left">
                <button type="button" className="watch-ctrl-btn" aria-label={playing ? t("Pause") : t("Play")} onClick={event => {
                  event.currentTarget.blur();
                  togglePlay();
                }}>
                  {playing ? <IconPause/> : <IconPlay/>}
                </button>
                <div className="watch-volume-group">
                  <button type="button" className="watch-ctrl-btn" aria-label={muted ? t("Unmute") : t("Mute")} onClick={event => {
                    event.currentTarget.blur();
                    toggleMute();
                  }}>
                    <IconVolume muted={muted} volume={volume}/>
                  </button>
                  <input
                    type="range"
                    className="watch-volume-slider"
                    aria-label={t("Volume")}
                    min="0"
                    max="1"
                    step="0.05"
                    value={muted ? 0 : volume}
                    onChange={event => changeVolume(Number(event.target.value))}
                  />
                </div>
                <span className="watch-time-display">{formatTime(currentTime)} / {formatTime(duration)}</span>
              </div>
              <div className="watch-controls-right">
                {subtitles.length > 0 && <button
                  type="button"
                  className={"watch-ctrl-btn watch-cc-btn" + (mainId ? " is-active" : "")}
                  aria-pressed={Boolean(mainId)}
                  aria-label={t("Toggle subtitles (right-click for tracks)")}
                  title={t("Subtitles (left-click: on/off, right-click: track settings)")}
                  onClick={event => {
                    event.currentTarget.blur();
                    setOpenMenu(null);
                    toggleCaptions();
                  }}
                  onContextMenu={event => {
                    event.preventDefault();
                    setOpenMenu(current => current === "cc" ? null : "cc");
                  }}
                >
                  <IconCaptions/>
                </button>}
                <button
                  type="button"
                  className={"watch-ctrl-btn" + (openMenu === "settings" ? " is-active" : "")}
                  aria-expanded={openMenu === "settings"}
                  aria-label={t("Video settings")}
                  title={t("Settings")}
                  onClick={event => {
                    event.currentTarget.blur();
                    setActiveWord(null);
                    setSettingsTab("main");
                    setOpenMenu(current => current === "settings" ? null : "settings");
                  }}
                >
                  <IconSettings/>
                </button>
                <button
                  type="button"
                  className="watch-ctrl-btn"
                  aria-label={isFullscreen ? t("Exit fullscreen") : t("Fullscreen")}
                  title={isFullscreen ? t("Exit fullscreen") : t("Fullscreen")}
                  onClick={event => {
                    event.currentTarget.blur();
                    toggleFullscreen();
                  }}
                >
                  <IconExpand active={isFullscreen}/>
                </button>
              </div>
            </div>
          </div>}

          {(!media || failed) && <div id="watch-source">
            <p id="watch-source-status">{failed ? t("This video could not be played. Try another file or link.") : t("No video has been added for this title.")}</p>
            <button type="button" id="watch-add" onClick={() => onAddVideo(film.title)}>{t("Add a video")}</button>
          </div>}
        </div>
        {currentSubtitle && <div id="watch-subtitles">
          <button type="button" id="watch-save-line" disabled={!text.trim()} onClick={() => openWordInspector(text.trim())}>{t("Inspect current line")}</button>
          <p className="watch-cue-hint">{t("Select a word or drag across the subtitles to translate a phrase. Use the star to save it.")}</p>
        </div>}
        {details?.description && <p className="film-synopsis">{details.description}</p>}
        {media?.warnings?.length > 0 && <ul className="watch-media-warnings" aria-label={t("Media processing notes")}>
          {media.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>}
      </section>
      <aside className="watch-sidebar" aria-labelledby="watch-words-heading">
        <div className="watch-sidebar-heading">
          <h2 id="watch-words-heading">{t("Saved words")}</h2>
          <a href="#/collections" onClick={() => {
            const note = savedActiveNote || notes.at(-1);
            if (note) onSelectCollection(note.groupId);
          }}>{t("Collection")} <span aria-hidden="true">⟶</span></a>
        </div>
        <div className="watch-notes">
          <p id="watch-empty" hidden={notes.length > 0}>{t("Saved words from this video will appear here.")}</p>
          <ul id="watch-words">{notes.map(note => <li key={note.id}>
            <button type="button" className="watch-note-word" aria-expanded={activeWord?.id === note.id} onClick={() => {
              setOpenMenu(null);
              selectTranslationMode(preferences.autoAnalyze && !(note.translationTerm && note.transcription && note.examples));
              setActiveWord(activeWord?.id === note.id ? null : note);
            }}>
              <strong>{note.word.toLowerCase()} <small className="ipa">{note.transcription}</small></strong>
              <span lang="ru">{note.translationTerm}</span>
            </button>
            <button type="button" className="watch-note-time" aria-label={t("Go to") + " " + formatTime(note.time)} onClick={() => {
              setActiveWord(null);
              seekTo(note.time);
              playMedia();
            }}>{formatTime(note.time)}</button>
            <button type="button" aria-label={t("Remove") + " " + note.word} onClick={() => {
              if (savedActiveNote?.id === note.id) setActiveWord(null);
              onRemove(note.id);
            }}>×</button>
            {activeWord?.id === note.id && <div className="note-detail">
              {onMoveWord && <>
                <h3>{t("Collection")}</h3>
                <Choice label={t("Move to collection")} value={note.groupId}
                  options={collections.groups.map(group => [group.id, group.id === "favorites" ? t(group.name) : group.name])}
                  onChange={groupId => onMoveWord(note.id, groupId)}/>
              </>}
              {aiState.loading && <p role="status">{t("Analyzing context…")}</p>}
              {aiState.error && <div className="watch-ai-error">
                <p role="alert">{aiState.error}</p>
                <button type="button" onClick={() => setRetryKey(value => value + 1)}>{t("Retry")}</button>
              </div>}
              {aiState.data && term !== note.translationTerm && <p lang="ru"><strong>{term}</strong></p>}
              <h3>{t("Context")}</h3>
              <p><ContextText text={note.context} term={note.word}/></p>
              {translated && <p lang="ru"><ContextText text={translated} term={term}/></p>}
              {examples && <><h3>{t("Examples")}</h3><p className="examples"><ContextText text={examples} term={note.word}/></p></>}
              {aiState.data?.explanation && <p lang="ru">{aiState.data.explanation}</p>}
              {!analysisRequested && !examples && <button type="button" className="watch-analyze"
                onClick={() => selectTranslationMode(true)}>{t("Analyze in context with AI")}</button>}
            </div>}
          </li>)}</ul>
          <button type="button" id="watch-collect" aria-pressed={saved} onClick={onToggleFilm}>{saved ? t("Remove from collection") : t("Save to collection")}</button>
        </div>
      </aside>
    </div>
  </main>;
}
