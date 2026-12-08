import React, {useEffect, useRef, useState} from "react";
import Hls from "hls.js";
import {formatTime} from "./media.js";

const wordPattern = /[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/u;
const wordSeparator = new RegExp("(" + wordPattern.source + ")", "u");

export function Watch({route, collections, saved, onToggleFilm, onAddVideo, onSelectCollection, onSave, onRemove}) {
  const {film, details, media, back, label} = route;
  const source = media || film;
  const sourceId = source.wordSourceId || "title:" + source.title.toLowerCase();
  const player = useRef(null);
  const screen = useRef(null);
  const heading = useRef(null);
  const hlsRef = useRef(null);
  const initialAudioSelected = useRef(false);
  const trackRefs = useRef({});
  const [cue, setCue] = useState(null);
  const [mainId, setMainId] = useState(null);
  const [translationId, setTranslationId] = useState(null);
  const [audioTracks, setAudioTracks] = useState([]);
  const [audioIndex, setAudioIndex] = useState(0);
  const [qualityLevels, setQualityLevels] = useState([]);
  const [qualityIndex, setQualityIndex] = useState(-1);
  const [sourceResolution, setSourceResolution] = useState("");
  const [nativeAudioSupported, setNativeAudioSupported] = useState(false);
  const [selectedId, setSelectedId] = useState(null);
  const [showRussian, setShowRussian] = useState(true);
  const [captionSize, setCaptionSize] = useState(100);
  const [captionBackground, setCaptionBackground] = useState("dark");
  const [resumePoint, setResumePoint] = useState(null);
  const [started, setStarted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [failed, setFailed] = useState(false);
  const subtitles = media?.subtitles || Object.entries(media?.tracks || {}).map(([lang, url]) => ({
    id: lang, lang, label: lang === "en" ? "English" : lang === "ru" ? "Russian" : lang, url
  }));
  const notes = collections.words.filter(note => note.sourceId === sourceId);
  const selected = notes.find(note => note.id === selectedId);
  const text = cue?.getCueAsHTML().textContent || "";
  const metadata = [details?.genre, details?.years || details?.year, details?.seasons && details.seasons + " seasons"];
  const currentSubtitle = subtitles.find(track => track.id === mainId);
  const audioOptions = audioTracks.length ? audioTracks.map((track, index) => ({
    id: index, label: media?.audio?.[index]?.label || track.name || track.lang || "Track " + (index + 1)
  })) : (media?.audio || []).map((track, index) => ({
    id: index, label: track.label || track.lang || "Track " + (index + 1)
  }));
  const canChooseAudio = audioOptions.length > 0 && (Boolean(hlsRef.current) || nativeAudioSupported);
  const progressId = source.slug || film.slug || source.id || film.id || film.image || sourceId;
  const progressKey = "recue-watch-progress:" + progressId;

  useEffect(() => { heading.current.focus({preventScroll: true}); }, []);

  useEffect(() => {
    const video = player.current;
    setFailed(false);
    setStarted(false);
    setAudioTracks([]);
    setAudioIndex(0);
    setQualityLevels([]);
    setQualityIndex(-1);
    setSourceResolution("");
    initialAudioSelected.current = false;
    setNativeAudioSupported(false);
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
        })).sort((a, b) => a.height - b.height));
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
  }, [media]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("recue-caption-style-v1") || "{}");
      if (saved.size) setCaptionSize(Number(saved.size));
      if (saved.background) setCaptionBackground(saved.background);
    } catch { /* Use the player defaults when storage is unavailable. */ }
  }, []);

  useEffect(() => {
    try { localStorage.setItem("recue-caption-style-v1", JSON.stringify({size: captionSize, background: captionBackground})); }
    catch { /* Caption preferences are optional. */ }
  }, [captionSize, captionBackground]);

  useEffect(() => {
    const video = player.current;
    if (!video || !media) return;
    let lastSaved = 0;
    const readProgress = () => {
      try {
        const saved = Number(localStorage.getItem(progressKey));
        if (Number.isFinite(saved) && saved > 5 && Number.isFinite(video.duration) && saved < video.duration - 10)
          setResumePoint(saved);
        else setResumePoint(null);
      } catch { setResumePoint(null); }
    };
    const saveProgress = (force = false) => {
      if (!Number.isFinite(video.currentTime) || video.currentTime < 1 || video.ended) return;
      const now = Date.now();
      if (!force && now - lastSaved < 5000) return;
      lastSaved = now;
      try { localStorage.setItem(progressKey, String(video.currentTime)); } catch { /* Progress is optional. */ }
      if (video.paused && Number.isFinite(video.duration) && video.currentTime < video.duration - 10)
        setResumePoint(video.currentTime);
    };
    const saveProgressNow = () => saveProgress(true);
    const handleEnded = () => {
      try { localStorage.removeItem(progressKey); } catch { /* Progress is optional. */ }
      setResumePoint(null);
    };
    video.addEventListener("loadedmetadata", readProgress);
    video.addEventListener("durationchange", readProgress);
    video.addEventListener("timeupdate", saveProgress);
    video.addEventListener("pause", saveProgressNow);
    video.addEventListener("seeked", saveProgressNow);
    video.addEventListener("ended", handleEnded);
    window.addEventListener("pagehide", saveProgressNow);
    readProgress();
    return () => {
      saveProgress(true);
      video.removeEventListener("loadedmetadata", readProgress);
      video.removeEventListener("durationchange", readProgress);
      video.removeEventListener("timeupdate", saveProgress);
      video.removeEventListener("pause", saveProgressNow);
      video.removeEventListener("seeked", saveProgressNow);
      video.removeEventListener("ended", handleEnded);
      window.removeEventListener("pagehide", saveProgressNow);
    };
  }, [media, progressKey]);

  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement === screen.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  useEffect(() => {
    const preferred = subtitles.find(track => track.lang === "en") || subtitles[0];
    const translation = subtitles.find(track => track.lang === "ru" && track.id !== preferred?.id);
    setMainId(preferred?.id || null);
    setTranslationId(translation?.id || null);
    setCue(null);
  }, [media]);

  useEffect(() => {
    for (const track of subtitles) {
      const textTrack = trackRefs.current[track.id]?.track;
      if (textTrack) {
        textTrack.mode = track.id === mainId || track.id === translationId ? "hidden" : "disabled";
      }
    }
    const activeTrack = trackRefs.current[mainId]?.track;
    if (!activeTrack) {
      setCue(null);
      return;
    }
    const update = () => setCue(activeTrack.activeCues?.[0] || null);
    activeTrack.addEventListener("cuechange", update);
    update();
    return () => activeTrack.removeEventListener("cuechange", update);
  }, [media, mainId, translationId]);

  function play() {
    player.current?.play().catch(() => {});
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

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await screen.current?.requestFullscreen();
    } catch { /* Fullscreen can be disabled by browser policy. */ }
  }

  function continueWatching() {
    if (!player.current || resumePoint == null) return;
    player.current.currentTime = resumePoint;
    player.current.play().catch(() => {});
    setResumePoint(null);
  }

  function save(word) {
    const known = notes.find(note => note.word.toLowerCase() === word.toLowerCase() && note.time === cue.startTime);
    if (known) return setSelectedId(known.id);
    const id = crypto.randomUUID();
    const translation = trackRefs.current[translationId]?.track.activeCues?.[0]?.getCueAsHTML().textContent ?? "";
    onSave(source, sourceId, {id, word, time: cue.startTime, context: text, translation});
    setSelectedId(id);
  }

  return <main id="watch-page" aria-labelledby="watch-title">
    <div className="watch-breadcrumb"><a id="watch-back" href={back}>{label}</a><span id="watch-crumb">{film.title}</span></div>
    <div className="watch-layout">
      <section aria-labelledby="watch-title">
        <div className="watch-heading">
          <h1 id="watch-title" ref={heading} tabIndex={-1}>{film.title}</h1>
          <div id="watch-meta">{metadata.filter(Boolean).map(item => <span key={item} className="watch-tag">{item}</span>)}
            {details?.level && <span className="badge">{details.level}</span>}
          </div>
        </div>
        <div className="watch-screen" ref={screen} style={{
          "--watch-caption-scale": captionSize / 100,
          "--watch-caption-size": `${captionSize}%`,
          "--watch-caption-bg": captionBackground === "clear" ? "transparent" : captionBackground === "black" ? "#000" : "#000b"
        }}>
          <video id="watch-video" ref={player} controls={Boolean(media) && !failed} controlsList="nofullscreen" playsInline preload="metadata" aria-label="Video player"
          src={media?.hls ? undefined : media?.url} onLoadedMetadata={event => setSourceResolution(`${event.currentTarget.videoHeight}p`)}
            onPlay={() => { setStarted(true); setResumePoint(null); }}
            onError={event => { if (event.target === player.current) setFailed(true); }}>
            {subtitles.map(track => <track key={track.id} ref={element => {
              if (element) trackRefs.current[track.id] = element;
              else delete trackRefs.current[track.id];
            }} kind="subtitles" label={track.label} srcLang={track.lang} src={track.url}/>)}
          </video>
          {media && <div className="watch-player-tools" aria-label="Video settings">
            {canChooseAudio && <details className="watch-player-menu">
              <summary>Audio</summary><div className="watch-player-options">
                {audioOptions.map((track, index) => <button type="button" key={track.id} aria-pressed={audioIndex === index} onClick={() => changeAudio(index)}>{track.label}</button>)}
              </div>
            </details>}
            {subtitles.length > 0 && <details className="watch-player-menu">
              <summary>Subtitles</summary><div className="watch-player-options">
                <button type="button" aria-pressed={!mainId} onClick={() => setMainId(null)}>Off</button>
                {subtitles.map(track => <button type="button" key={track.id} aria-pressed={track.id === mainId} onClick={() => {
                  setMainId(track.id);
                  if (translationId === track.id) setTranslationId(null);
                }}>{track.label}</button>)}
              </div>
            </details>}
            {subtitles.length > 1 && <details className="watch-player-menu">
              <summary>Translation</summary><div className="watch-player-options">
                <button type="button" aria-pressed={!translationId} onClick={() => setTranslationId(null)}>Off</button>
                {subtitles.filter(track => track.id !== mainId).map(track => <button type="button" key={track.id} aria-pressed={track.id === translationId} onClick={() => setTranslationId(track.id)}>{track.label}</button>)}
              </div>
            </details>}
            <details className="watch-player-menu">
              <summary>Quality</summary><div className="watch-player-options">
                <button type="button" aria-pressed={qualityIndex === -1} onClick={() => changeQuality(-1)}>Auto</button>
                {qualityLevels.map(level => <button type="button" key={level.index} aria-pressed={qualityIndex === level.index} onClick={() => changeQuality(level.index)}>
                  {level.height}p{level.bitrate ? ` · ${Math.round(level.bitrate / 1000)} kbps` : ""}
                </button>)}
                {!qualityLevels.length && <button type="button" disabled>
                  {sourceResolution ? `Original · ${sourceResolution}` : "Original source"}
                </button>}
              </div>
            </details>
            <details className="watch-player-menu">
              <summary>CC style</summary><div className="watch-player-options watch-caption-settings">
                <label htmlFor="watch-caption-size">Size <output>{captionSize}%</output></label>
                <input id="watch-caption-size" type="range" min="75" max="160" step="5" value={captionSize} onChange={event => setCaptionSize(Number(event.target.value))}/>
                <label htmlFor="watch-caption-background">Background</label>
                <select id="watch-caption-background" value={captionBackground} onChange={event => setCaptionBackground(event.target.value)}>
                  <option value="dark">Dark</option><option value="black">Black</option><option value="clear">Transparent</option>
                </select>
              </div>
            </details>
            <button type="button" className="watch-fullscreen" onClick={toggleFullscreen}>{isFullscreen ? "Exit fullscreen" : "Fullscreen"}</button>
          </div>}
          {currentSubtitle && mainId && <div id="watch-caption-overlay" aria-live="off">
            <p id="watch-cue">{text.trim() ? text.split(wordSeparator).map((part, index) =>
              wordPattern.test(part) ? <button type="button" key={index} onClick={() => save(part)}>{part}</button> : part
            ) : null}</p>
          </div>}
          <button type="button" id="watch-play" aria-label="Play" hidden={!media || started || failed} onClick={play}/>
          {selected && <aside className="watch-word-panel" aria-label="Selected word details">
            <button type="button" className="watch-word-close" aria-label="Close word details" onClick={() => setSelectedId(null)}>×</button>
            <p className="watch-word-label">Word</p><h2>{selected.word}</h2>
            <p className="watch-word-label">Context</p><p className="watch-word-context">{selected.context}</p>
            {selected.translation && showRussian && <><p className="watch-word-label">Translation subtitle</p><p className="watch-word-context" lang="ru">{selected.translation}</p></>}
            <button type="button" className="watch-word-time" onClick={() => {
              if (!player.current) return;
              player.current.currentTime = selected.time;
              player.current.play().catch(() => {});
            }}>Go to {formatTime(selected.time)}</button>
          </aside>}
          {(!media || failed) && <div id="watch-source">
            <p id="watch-source-status">{failed ? "This video could not be played. Try another file or direct video link." : "No video has been added for this title."}</p>
            <button type="button" id="watch-add" onClick={() => onAddVideo(film.title)}>Add a video</button>
          </div>}
        </div>
        {resumePoint != null && <button type="button" id="watch-resume" onClick={continueWatching}>Continue from {formatTime(resumePoint)}</button>}
        {currentSubtitle && <div id="watch-subtitles">
          <button type="button" id="watch-save-line" disabled={!text.trim()} onClick={() => save(text.trim())}>Save current line</button>
          <p className="watch-cue-hint">Click a word on the video to open its context. Use its time in the saved list to seek.</p>
        </div>}
        {media?.warnings?.length > 0 && <ul className="watch-media-warnings" aria-label="Media processing notes">
          {media.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>}
      </section>
      <aside className="watch-sidebar" aria-labelledby="watch-words-heading">
        <div className="watch-sidebar-heading">
          <h2 id="watch-words-heading">Saved words</h2>
          <a href="#/collections" onClick={() => {
            const note = selected || notes.at(-1);
            if (note) onSelectCollection(note.groupId);
          }}>Collection <span aria-hidden="true">⟶</span></a>
        </div>
        <div className="watch-notes">
          <p id="watch-empty" hidden={notes.length > 0}>Saved words from this video will appear here.</p>
          <ul id="watch-words">{notes.map(note => <li key={note.id}>
            <button type="button" className="watch-note-word" aria-pressed={note.id === selectedId} onClick={() => setSelectedId(note.id)}>{note.word}</button>
            <button type="button" className="watch-note-time" aria-label={`Go to ${formatTime(note.time)}`} onClick={() => {
              if (!player.current) return;
              player.current.currentTime = note.time;
              player.current.play().catch(() => {});
            }}>{formatTime(note.time)}</button>
            <button type="button" aria-label={"Remove " + note.word} onClick={() => onRemove(note.id)}>×</button>
          </li>)}</ul>
          {selected && <div id="watch-context">
            <h3>Context</h3>
            <p id="watch-context-text">{selected.context}</p>
            {selected.translation && showRussian && <p id="watch-translation" lang="ru">{selected.translation}</p>}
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
