import React, {useEffect, useRef, useState} from "react";
import Hls from "hls.js";
import {analyzePhrase, formatTime} from "./media.js";

const wordPattern = /[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/u;
const wordSeparator = new RegExp("(" + wordPattern.source + ")", "u");
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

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

export function Watch({route, collections, saved, onToggleFilm, onAddVideo, onSelectCollection, onSave, onMoveWord, onRemove, onBack}) {
  const {film, details, media, back, label} = route;
  const source = media || film;
  const sourceId = source.wordSourceId || "title:" + source.title.toLowerCase();
  const isYouTube = Boolean(media?.youtube_id);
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
  const [aiState, setAiState] = useState({loading: false, data: null, error: ""});
  const [aiRetryKey, setAiRetryKey] = useState(0);
  const [showRussian, setShowRussian] = useState(true);
  const [captionSize, setCaptionSize] = useState(100);
  const [captionBackground, setCaptionBackground] = useState("dark");
  const [pauseOnWordClick, setPauseOnWordClick] = useState(true);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [openMenu, setOpenMenu] = useState(null); // null | "settings" | "cc"
  const [settingsTab, setSettingsTab] = useState("main");

  const [resumePoint, setResumePoint] = useState(null);
  const [started, setStarted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [failed, setFailed] = useState(false);

  const subtitles = media?.subtitles || Object.entries(media?.tracks || {}).map(([lang, url]) => ({
    id: lang, lang, label: lang === "en" ? "English" : lang === "ru" ? "Russian" : lang, url
  }));
  const notes = collections.words.filter(note => note.sourceId === sourceId);
  const savedActiveNote = activeWord
    ? notes.find(note => note.word.toLowerCase() === activeWord.word.toLowerCase() && Math.abs(note.time - activeWord.time) < 0.5)
    : null;
  const text = cleanCueText(cue);
  const metadata = [details?.genre, details?.years || details?.year, details?.seasons && details.seasons + " seasons"];
  const currentSubtitle = subtitles.find(track => track.id === mainId);
  const currentTranslation = subtitles.find(track => track.id === translationId);
  const audioOptions = audioTracks.length ? audioTracks.map((track, index) => ({
    id: index, label: media?.audio?.[index]?.label || track.name || track.lang || "Track " + (index + 1)
  })) : (media?.audio || []).map((track, index) => ({
    id: index, label: track.label || track.lang || "Track " + (index + 1)
  }));
  const canChooseAudio = !isYouTube && audioOptions.length > 0 && (Boolean(hlsRef.current) || nativeAudioSupported);
  const progressId = source.slug || film.slug || source.id || film.id || film.image || sourceId;
  const progressKey = "recue-watch-progress:" + progressId;

  useEffect(() => { heading.current.focus({preventScroll: true}); }, []);

  // Load persisted player & caption preferences
  useEffect(() => {
    try {
      const savedStyle = JSON.parse(localStorage.getItem("recue-caption-style-v1") || "{}");
      if (savedStyle.size) setCaptionSize(Number(savedStyle.size));
      if (savedStyle.background) setCaptionBackground(savedStyle.background);
      if (typeof savedStyle.pauseOnWordClick === "boolean") setPauseOnWordClick(savedStyle.pauseOnWordClick);
    } catch { /* Use defaults when storage is unavailable. */ }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem("recue-caption-style-v1", JSON.stringify({
        size: captionSize,
        background: captionBackground,
        pauseOnWordClick
      }));
    } catch { /* Preferences are optional. */ }
  }, [captionSize, captionBackground, pauseOnWordClick]);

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
              const jumpTo = Number(sessionStorage.getItem("recue-watch-seek:" + progressId));
              if (Number.isFinite(jumpTo) && jumpTo >= 0) {
                sessionStorage.removeItem("recue-watch-seek:" + progressId);
                event.target.seekTo?.(jumpTo, true);
                event.target.playVideo?.();
                return;
              }
            } catch {}
            try {
              const savedPos = Number(localStorage.getItem(progressKey));
              if (Number.isFinite(savedPos) && savedPos > 1 && (!dur || savedPos < dur - 5)) {
                setResumePoint(savedPos);
              }
            } catch {}
          },
          onStateChange: event => {
            if (cancelled) return;
            const state = event.data;
            if (state === YT.PlayerState.PLAYING) {
              setStarted(true);
              setPlaying(true);
              setResumePoint(null);
            } else if (state === YT.PlayerState.PAUSED) {
              setPlaying(false);
              const t = event.target.getCurrentTime?.() || 0;
              if (t > 1) {
                try { localStorage.setItem(progressKey, String(t)); } catch {}
              }
            } else if (state === YT.PlayerState.ENDED) {
              setPlaying(false);
              try { localStorage.removeItem(progressKey); } catch {}
              setResumePoint(null);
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
        if (Number.isFinite(t)) setCurrentTime(t);
        if (Number.isFinite(dur) && dur > 0) setDuration(dur);
        const now = Date.now();
        if (t > 1 && now - lastSaved > 5000) {
          lastSaved = now;
          try { localStorage.setItem(progressKey, String(t)); } catch {}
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
        if (Number.isFinite(t) && t > 1) localStorage.setItem(progressKey, String(t));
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
      if (Number.isFinite(video.duration)) setDuration(video.duration);
      try {
        const jumpTo = Number(sessionStorage.getItem("recue-watch-seek:" + progressId));
        if (Number.isFinite(jumpTo) && jumpTo >= 0) {
          sessionStorage.removeItem("recue-watch-seek:" + progressId);
          video.currentTime = jumpTo;
          video.play().catch(() => {});
          setResumePoint(null);
          return;
        }
      } catch {}
      try {
        const savedPos = Number(localStorage.getItem(progressKey));
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : (media?.duration || 0);
        if (Number.isFinite(savedPos) && savedPos > 1 && (!dur || savedPos < dur - 5))
          setResumePoint(savedPos);
        else setResumePoint(null);
      } catch { setResumePoint(null); }
    };
    const saveProgress = (force = false) => {
      if (Number.isFinite(video.currentTime)) setCurrentTime(video.currentTime);
      if (!Number.isFinite(video.currentTime) || video.currentTime < 1 || video.ended) return;
      const now = Date.now();
      if (!force && now - lastSaved < 5000) return;
      lastSaved = now;
      try { localStorage.setItem(progressKey, String(video.currentTime)); } catch {}
      if (video.paused && Number.isFinite(video.duration) && video.currentTime < video.duration - 10)
        setResumePoint(video.currentTime);
    };
    const saveProgressNow = () => saveProgress(true);
    const onPlay = () => { setPlaying(true); setStarted(true); setResumePoint(null); };
    const onPause = () => { setPlaying(false); saveProgress(true); };
    const onVolume = () => { setVolume(video.volume); setMuted(video.muted); };
    const onRate = () => setPlaybackRate(video.playbackRate);
    const handleEnded = () => {
      setPlaying(false);
      try { localStorage.removeItem(progressKey); } catch {}
      setResumePoint(null);
    };
    video.addEventListener("loadedmetadata", readProgress);
    video.addEventListener("durationchange", readProgress);
    video.addEventListener("timeupdate", saveProgress);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("seeked", saveProgressNow);
    video.addEventListener("volumechange", onVolume);
    video.addEventListener("ratechange", onRate);
    video.addEventListener("ended", handleEnded);
    window.addEventListener("pagehide", saveProgressNow);
    readProgress();
    return () => {
      saveProgress(true);
      video.removeEventListener("loadedmetadata", readProgress);
      video.removeEventListener("durationchange", readProgress);
      video.removeEventListener("timeupdate", saveProgress);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeked", saveProgressNow);
      video.removeEventListener("volumechange", onVolume);
      video.removeEventListener("ratechange", onRate);
      video.removeEventListener("ended", handleEnded);
      window.removeEventListener("pagehide", saveProgressNow);
    };
  }, [media, progressKey, isYouTube]);

  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement === screen.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  // Default subtitle selection when media changes
  useEffect(() => {
    const preferred = subtitles.find(track => track.lang === "en") || subtitles[0];
    const translation = subtitles.find(track => track.lang === "ru" && track.id !== preferred?.id);
    setMainId(preferred?.id || null);
    lastMainId.current = preferred?.id || null;
    setTranslationId(translation?.id || null);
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
    if (!playing || openMenu || activeWord) {
      clearTimeout(hideTimer.current);
      setControlsVisible(true);
    } else {
      revealControls();
    }
    return () => clearTimeout(hideTimer.current);
  }, [playing, openMenu, activeWord]);

  // Keyboard shortcuts: Space (play/pause), Left/Right arrows (-/+10s), Escape (close menus)
  useEffect(() => {
    const onKey = event => {
      if (event.key === "Escape") {
        if (openMenu) setOpenMenu(null);
        else if (activeWord) setActiveWord(null);
        return;
      }
      if (!media || failed || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable) return;
      }
      if (event.code === "Space" || event.key === " ") {
        if (target instanceof HTMLElement && target.closest("a, summary")) return;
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
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await screen.current?.requestFullscreen();
    } catch { /* Fullscreen can be disabled by browser policy. */ }
  }

  function continueWatching() {
    if (resumePoint == null) return;
    seekTo(resumePoint);
    playMedia();
    setResumePoint(null);
  }

  function openWordInspector(word) {
    const trimmed = word.trim();
    if (!trimmed) return;
    const time = cue?.startTime ?? currentTime;
    const translation = isYouTube
      ? translationCueText
      : (cleanCueText(trackRefs.current[translationId]?.track.activeCues?.[0]) || translationCueText);
    setOpenMenu(null);
    setAiRetryKey(0);
    setActiveWord({word: trimmed, time, context: text, translation});
    if (pauseOnWordClick) pauseMedia();
  }

  // Fetch AI contextual translation & explanation when a word is inspected
  useEffect(() => {
    if (!activeWord?.word) {
      setAiState({loading: false, data: null, error: ""});
      return;
    }
    const controller = new AbortController();
    setAiState({loading: true, data: null, error: ""});
    analyzePhrase({
      word: activeWord.word,
      context: activeWord.context || activeWord.word,
      targetLanguage: "ru",
      force: aiRetryKey > 0,
      signal: controller.signal
    }).then(data => {
      if (!controller.signal.aborted) setAiState({loading: false, data, error: ""});
    }).catch(error => {
      if (error.name === "AbortError" || controller.signal.aborted) return;
      setAiState({loading: false, data: null, error: error.message || "Не удалось разобрать слово."});
    });
    return () => controller.abort();
  }, [activeWord?.word, activeWord?.context, aiRetryKey]);

  function toggleStarActiveWord() {
    if (!activeWord) return;
    if (savedActiveNote) {
      onRemove(savedActiveNote.id);
      return;
    }
    onSave(source, sourceId, {
      id: crypto.randomUUID(),
      word: activeWord.word,
      time: activeWord.time,
      context: activeWord.context,
      translation: activeWord.translation || aiState.data?.context_translation || "",
      translationTerm: activeWord.translationTerm || aiState.data?.translation || ""
    });
  }

  function handleVideoScreenClick() {
    if (activeWord || openMenu) {
      setActiveWord(null);
      setOpenMenu(null);
      return;
    }
    if (media && !failed) togglePlay();
  }

  const currentQualityLabel = qualityIndex === -1
    ? "Auto"
    : (qualityLevels.find(level => level.index === qualityIndex)?.height + "p" || "Auto");
  const currentAudioLabel = audioOptions[audioIndex]?.label || "Default";
  const showControlsBar = Boolean(media) && !failed && (controlsVisible || !playing || Boolean(openMenu));

  return <main id="watch-page" aria-labelledby="watch-title">
    <div className="watch-breadcrumb"><a id="watch-back" href={back} onClick={event => {
      if (onBack) {
        event.preventDefault();
        onBack(back);
      }
    }}>{label}</a><span id="watch-crumb">{film.title}</span></div>
    <div className="watch-layout">
      <section aria-labelledby="watch-title">
        <div className="watch-heading">
          <h1 id="watch-title" ref={heading} tabIndex={-1}>{film.title}</h1>
          <div id="watch-meta">{metadata.filter(Boolean).map(item => <span key={item} className="watch-tag">{item}</span>)}
            {details?.level && <span className="badge">{details.level}</span>}
          </div>
        </div>
        <div
          className={"watch-screen" + (showControlsBar ? " controls-visible" : "")}
          ref={screen}
          onMouseMove={revealControls}
          onMouseLeave={() => { if (playing && !openMenu && !activeWord) setControlsVisible(false); }}
          style={{
            "--watch-caption-scale": captionSize / 100,
            "--watch-caption-size": `${captionSize}%`,
            "--watch-caption-bg": captionBackground === "clear" ? "transparent" : captionBackground === "black" ? "#000" : "#000b"
          }}
        >
          {isYouTube ? <>
            <div ref={ytContainer} className="watch-youtube-frame" aria-label="YouTube video player"/>
            <div className="watch-click-shield" onClick={handleVideoScreenClick} onDoubleClick={toggleFullscreen}/>
          </> : <video
            id="watch-video"
            ref={player}
            playsInline
            preload="metadata"
            aria-label="Video player"
            src={media?.hls ? undefined : media?.url}
            onClick={handleVideoScreenClick}
            onDoubleClick={toggleFullscreen}
            onLoadedMetadata={event => setSourceResolution(`${event.currentTarget.videoHeight}p`)}
            onError={event => { if (event.target === player.current) setFailed(true); }}
          >
            {subtitles.map(track => <track key={track.id} ref={element => {
              if (element) trackRefs.current[track.id] = element;
              else delete trackRefs.current[track.id];
            }} kind="subtitles" label={track.label} srcLang={track.lang} src={track.url}/>)}
          </video>}

          {currentSubtitle && mainId && <div id="watch-caption-overlay" aria-live="off">
            <p id="watch-cue">{text.trim() ? text.split(wordSeparator).map((part, index) =>
              wordPattern.test(part) ? <button type="button" key={index} onClick={event => {
                event.stopPropagation();
                openWordInspector(part);
              }}>{part}</button> : part
            ) : null}</p>
          </div>}

          <button type="button" id="watch-play" aria-label="Play" hidden={!media || started || failed} onClick={event => {
            event.stopPropagation();
            playMedia();
          }}/>

          {activeWord && <aside className="watch-word-panel" aria-label="Selected word details" onClick={event => event.stopPropagation()}>
            <div className="watch-word-header">
              <h2>{activeWord.word}</h2>
              <button
                type="button"
                className={"watch-word-star" + (savedActiveNote ? " is-saved" : "")}
                aria-pressed={Boolean(savedActiveNote)}
                aria-label={savedActiveNote ? "Remove from collection" : "Add to collection"}
                title={savedActiveNote ? "Remove from collection" : "Add to collection"}
                onClick={toggleStarActiveWord}
              >
                <IconStar filled={Boolean(savedActiveNote)}/>
              </button>
              <button type="button" className="watch-word-close" aria-label="Close word details" onClick={() => setActiveWord(null)}>×</button>
            </div>
            <div className="watch-ai-box" lang="ru">
              {aiState.loading && <p className="watch-ai-status">Анализирую контекст…</p>}
              {aiState.error && <div className="watch-ai-error">
                <p role="alert">{aiState.error}</p>
                <button type="button" onClick={() => setAiRetryKey(value => value + 1)}>Повторить</button>
              </div>}
              {aiState.data && <>
                {aiState.data.translation && <p className="watch-ai-translation">{aiState.data.translation}</p>}
                {(aiState.data.base_form || aiState.data.part_of_speech) && <div className="watch-ai-meta">
                  {aiState.data.base_form && <span>{aiState.data.base_form}</span>}
                  {aiState.data.part_of_speech && <span>{aiState.data.part_of_speech}</span>}
                </div>}
                {aiState.data.explanation && <>
                  <p className="watch-word-label">Context explanation</p>
                  <p className="watch-ai-text">{aiState.data.explanation}</p>
                </>}
                {aiState.data.example && <>
                  <p className="watch-word-label">Example</p>
                  <p className="watch-ai-example">{aiState.data.example}</p>
                </>}
              </>}
            </div>
            <p className="watch-word-label">Context</p>
            <p className="watch-word-context">{activeWord.context}</p>
            {(activeWord.translation || aiState.data?.context_translation) && showRussian && <>
              <p className="watch-word-label">Translation</p>
              <p className="watch-word-context" lang="ru">{activeWord.translation || aiState.data?.context_translation}</p>
            </>}
            {savedActiveNote && onMoveWord && <label className="watch-word-collection">
              <span className="watch-word-label">Collection</span>
              <select
                value={savedActiveNote.groupId}
                onChange={event => onMoveWord(savedActiveNote.id, event.target.value)}
              >
                {collections.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
            </label>}
            <button type="button" className="watch-word-time" onClick={() => {
              seekTo(activeWord.time);
              playMedia();
            }}>Go to {formatTime(activeWord.time)}</button>
          </aside>}

          {media && !failed && openMenu === "cc" && <div className="watch-popover watch-cc-popover" role="menu" aria-label="Subtitle settings" onClick={event => event.stopPropagation()}>
            <div className="watch-popover-title">Subtitles</div>
            <button type="button" className="watch-popover-item" aria-pressed={!mainId} onClick={() => { selectMainSubtitle(null); setOpenMenu(null); }}>Off</button>
            {subtitles.map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === mainId} onClick={() => {
              selectMainSubtitle(track.id);
              setOpenMenu(null);
            }}>{track.label}</button>)}
            {subtitles.length > 1 && <>
              <div className="watch-popover-divider"/>
              <div className="watch-popover-title">Translation</div>
              <button type="button" className="watch-popover-item" aria-pressed={!translationId} onClick={() => setTranslationId(null)}>Off</button>
              {subtitles.filter(track => track.id !== mainId).map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === translationId} onClick={() => setTranslationId(track.id)}>{track.label}</button>)}
            </>}
          </div>}

          {media && !failed && openMenu === "settings" && <div className="watch-popover watch-settings-popover" role="menu" aria-label="Video settings" onClick={event => event.stopPropagation()}>
            {settingsTab === "main" && <>
              {canChooseAudio && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("audio")}>
                <span>Audio</span><span className="watch-popover-value">{currentAudioLabel} ›</span>
              </button>}
              {subtitles.length > 0 && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("subtitles")}>
                <span>Subtitles</span><span className="watch-popover-value">{currentSubtitle?.label || "Off"} ›</span>
              </button>}
              {subtitles.length > 1 && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("translation")}>
                <span>Translation</span><span className="watch-popover-value">{currentTranslation?.label || "Off"} ›</span>
              </button>}
              {!isYouTube && <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("quality")}>
                <span>Quality</span><span className="watch-popover-value">{qualityLevels.length ? currentQualityLabel : (sourceResolution || "Original")} ›</span>
              </button>}
              <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("speed")}>
                <span>Speed</span><span className="watch-popover-value">{playbackRate === 1 ? "Normal" : playbackRate + "x"} ›</span>
              </button>
              <button type="button" className="watch-popover-row" onClick={() => setSettingsTab("cc-style")}>
                <span>Subtitle style</span><span className="watch-popover-value">{captionSize}% ›</span>
              </button>
              <label className="watch-popover-toggle">
                <span>Pause on word click</span>
                <input type="checkbox" checked={pauseOnWordClick} onChange={event => setPauseOnWordClick(event.target.checked)}/>
              </label>
            </>}

            {settingsTab === "audio" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>‹ Audio</button>
              {audioOptions.map((track, index) => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={audioIndex === index} onClick={() => {
                changeAudio(index);
                setSettingsTab("main");
              }}>{track.label}</button>)}
            </>}

            {settingsTab === "subtitles" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>‹ Subtitles</button>
              <button type="button" className="watch-popover-item" aria-pressed={!mainId} onClick={() => { selectMainSubtitle(null); setSettingsTab("main"); }}>Off</button>
              {subtitles.map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === mainId} onClick={() => {
                selectMainSubtitle(track.id);
                setSettingsTab("main");
              }}>{track.label}</button>)}
            </>}

            {settingsTab === "translation" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>‹ Translation</button>
              <button type="button" className="watch-popover-item" aria-pressed={!translationId} onClick={() => { setTranslationId(null); setSettingsTab("main"); }}>Off</button>
              {subtitles.filter(track => track.id !== mainId).map(track => <button type="button" key={track.id} className="watch-popover-item" aria-pressed={track.id === translationId} onClick={() => {
                setTranslationId(track.id);
                setSettingsTab("main");
              }}>{track.label}</button>)}
            </>}

            {settingsTab === "quality" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>‹ Quality</button>
              <button type="button" className="watch-popover-item" aria-pressed={qualityIndex === -1} onClick={() => { changeQuality(-1); setSettingsTab("main"); }}>Auto</button>
              {qualityLevels.map(level => <button type="button" key={level.index} className="watch-popover-item" aria-pressed={qualityIndex === level.index} onClick={() => {
                changeQuality(level.index);
                setSettingsTab("main");
              }}>
                {level.height}p{level.bitrate ? ` · ${Math.round(level.bitrate / 1000)} kbps` : ""}
              </button>)}
              {!qualityLevels.length && <button type="button" className="watch-popover-item" disabled>
                {sourceResolution ? `Original · ${sourceResolution}` : "Original source"}
              </button>}
            </>}

            {settingsTab === "speed" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>‹ Speed</button>
              {SPEED_OPTIONS.map(rate => <button type="button" key={rate} className="watch-popover-item" aria-pressed={playbackRate === rate} onClick={() => {
                changeSpeed(rate);
                setSettingsTab("main");
              }}>{rate === 1 ? "Normal" : rate + "x"}</button>)}
            </>}

            {settingsTab === "cc-style" && <>
              <button type="button" className="watch-popover-back" onClick={() => setSettingsTab("main")}>‹ Subtitle style</button>
              <div className="watch-caption-settings">
                <label htmlFor="watch-caption-size">Size <output>{captionSize}%</output></label>
                <input id="watch-caption-size" type="range" min="75" max="160" step="5" value={captionSize} onChange={event => setCaptionSize(Number(event.target.value))}/>
                <label htmlFor="watch-caption-background">Background</label>
                <select id="watch-caption-background" value={captionBackground} onChange={event => setCaptionBackground(event.target.value)}>
                  <option value="dark">Dark</option>
                  <option value="black">Black</option>
                  <option value="clear">Transparent</option>
                </select>
              </div>
            </>}
          </div>}

          {media && !failed && <div className="watch-controls" onClick={event => event.stopPropagation()}>
            <input
              type="range"
              className="watch-timeline"
              aria-label="Seek video"
              min="0"
              max={duration || 100}
              step="0.1"
              value={Math.min(currentTime, duration || 100)}
              onChange={event => seekTo(Number(event.target.value))}
            />
            <div className="watch-controls-row">
              <div className="watch-controls-left">
                <button type="button" className="watch-ctrl-btn" aria-label={playing ? "Pause" : "Play"} onClick={event => {
                  event.currentTarget.blur();
                  togglePlay();
                }}>
                  {playing ? <IconPause/> : <IconPlay/>}
                </button>
                <div className="watch-volume-group">
                  <button type="button" className="watch-ctrl-btn" aria-label={muted ? "Unmute" : "Mute"} onClick={event => {
                    event.currentTarget.blur();
                    toggleMute();
                  }}>
                    <IconVolume muted={muted} volume={volume}/>
                  </button>
                  <input
                    type="range"
                    className="watch-volume-slider"
                    aria-label="Volume"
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
                  aria-label="Toggle subtitles (right-click for tracks)"
                  title="Subtitles (left-click: on/off, right-click: track settings)"
                  onClick={event => {
                    event.currentTarget.blur();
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
                  aria-label="Video settings"
                  title="Settings"
                  onClick={event => {
                    event.currentTarget.blur();
                    setSettingsTab("main");
                    setOpenMenu(current => current === "settings" ? null : "settings");
                  }}
                >
                  <IconSettings/>
                </button>
                <button
                  type="button"
                  className="watch-ctrl-btn"
                  aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
                  title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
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
            <p id="watch-source-status">{failed ? "This video could not be played. Try another file or link." : "No video has been added for this title."}</p>
            <button type="button" id="watch-add" onClick={() => onAddVideo(film.title)}>Add a video</button>
          </div>}
        </div>
        {resumePoint != null && <button type="button" id="watch-resume" onClick={continueWatching}>Continue from {formatTime(resumePoint)}</button>}
        {currentSubtitle && <div id="watch-subtitles">
          <button type="button" id="watch-save-line" disabled={!text.trim()} onClick={() => openWordInspector(text.trim())}>Inspect current line</button>
          <p className="watch-cue-hint">Click a word on the video to inspect it. Click the star to add it to your collection.</p>
        </div>}
        {media?.warnings?.length > 0 && <ul className="watch-media-warnings" aria-label="Media processing notes">
          {media.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>}
      </section>
      <aside className="watch-sidebar" aria-labelledby="watch-words-heading">
        <div className="watch-sidebar-heading">
          <h2 id="watch-words-heading">Saved words</h2>
          <a href="#/collections" onClick={() => {
            const note = savedActiveNote || notes.at(-1);
            if (note) onSelectCollection(note.groupId);
          }}>Collection <span aria-hidden="true">⟶</span></a>
        </div>
        <div className="watch-notes">
          <p id="watch-empty" hidden={notes.length > 0}>Saved words from this video will appear here.</p>
          <ul id="watch-words">{notes.map(note => <li key={note.id}>
            <button type="button" className="watch-note-word" aria-pressed={savedActiveNote?.id === note.id} onClick={() => { setAiRetryKey(0); setActiveWord(note); }}>{note.word}</button>
            <button type="button" className="watch-note-time" aria-label={`Go to ${formatTime(note.time)}`} onClick={() => {
              seekTo(note.time);
              playMedia();
            }}>{formatTime(note.time)}</button>
            <button type="button" aria-label={"Remove " + note.word} onClick={() => onRemove(note.id)}>×</button>
          </li>)}</ul>
          {savedActiveNote && <div id="watch-context">
            <h3>Context</h3>
            <p id="watch-context-text">{savedActiveNote.context}</p>
            {savedActiveNote.translation && showRussian && <p id="watch-translation" lang="ru">{savedActiveNote.translation}</p>}
          </div>}
          <details id="watch-options" hidden={!translationId && !notes.some(note => note.translation)}>
            <summary>Translation options</summary>
            <label><input type="checkbox" id="watch-show-russian" checked={showRussian} onChange={event => setShowRussian(event.target.checked)}/> Show translation</label>
          </details>
          <button type="button" id="watch-collect" aria-pressed={saved} onClick={onToggleFilm}>{saved ? "Remove from collection" : "Save to collection"}</button>
        </div>
      </aside>
    </div>
  </main>;
}
