import React, {useEffect, useRef, useState} from "react";
import {formatTime} from "./media.js";

const wordPattern = /[\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*/u;
const wordSeparator = new RegExp("(" + wordPattern.source + ")", "u");

export function Watch({route, collections, saved, onToggleFilm, onAddVideo, onSelectCollection, onSave, onRemove}) {
  const {film, details, media, back, label} = route;
  const source = media || film;
  const sourceId = source.wordSourceId || "title:" + source.title.toLowerCase();
  const player = useRef(null);
  const heading = useRef(null);
  const english = useRef(null);
  const russian = useRef(null);
  const [cue, setCue] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [showRussian, setShowRussian] = useState(true);
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const notes = collections.words.filter(note => note.sourceId === sourceId);
  const selected = notes.find(note => note.id === selectedId);
  const text = cue?.getCueAsHTML().textContent || "";
  const metadata = [details?.genre, details?.years || details?.year, details?.seasons && details.seasons + " seasons"];

  useEffect(() => { heading.current.focus({preventScroll: true}); }, []);
  useEffect(() => {
    const en = english.current?.track;
    const ru = russian.current?.track;
    const update = () => setCue(en.activeCues?.[0] || null);
    if (ru) ru.mode = en ? "hidden" : "showing";
    if (!en) return;
    en.mode = "showing";
    en.addEventListener("cuechange", update);
    update();
    return () => en.removeEventListener("cuechange", update);
  }, [media]);

  function play() {
    player.current.play().catch(() => {});
  }

  function save(word) {
    const known = notes.find(note => note.word.toLowerCase() === word.toLowerCase() && note.time === cue.startTime);
    if (known) return setSelectedId(known.id);
    const id = crypto.randomUUID();
    const translation = russian.current?.track.activeCues?.[0]?.getCueAsHTML().textContent ?? "";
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
        <div className="watch-screen">
          <video id="watch-video" ref={player} controls={Boolean(media) && !failed} playsInline preload="metadata" aria-label="Video player"
            src={media?.url} onPlay={() => setStarted(true)} onError={event => { if (event.target === player.current) setFailed(true); }}>
            {media?.tracks.en && <track ref={english} kind="subtitles" label="English" srcLang="en" src={media.tracks.en}/>}
            {media?.tracks.ru && <track ref={russian} kind="subtitles" label="Russian" srcLang="ru" src={media.tracks.ru}/>}
          </video>
          <button type="button" id="watch-play" aria-label="Play" hidden={!media || started || failed} onClick={play}/>
          {(!media || failed) && <div id="watch-source">
            <p id="watch-source-status">{failed ? "This video could not be played. Try another file or direct video link." : "No video has been added for this title."}</p>
            <button type="button" id="watch-add" onClick={() => onAddVideo(film.title)}>Add a video</button>
          </div>}
        </div>
        {media?.tracks.en && <div id="watch-subtitles">
          <div className="watch-caption-heading"><h2>English subtitle</h2>
            <button type="button" id="watch-replay" disabled={!text.trim()} onClick={() => { player.current.currentTime = cue.startTime; play(); }}>Replay line</button>
            <button type="button" id="watch-save-line" disabled={!text.trim()} onClick={() => save(text.trim())}>Save line</button>
          </div>
          <p id="watch-cue">{text.trim() ? text.split(wordSeparator).map((part, index) =>
            wordPattern.test(part) ? <button type="button" key={index} onClick={() => save(part)}>{part}</button> : part
          ) : "Waiting for an English subtitle…"}</p>
          <p className="watch-cue-hint">Select a word in the subtitle to save it.</p>
        </div>}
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
            <button type="button" aria-pressed={note.id === selectedId} onClick={() => {
              setSelectedId(note.id);
              if (player.current.readyState) player.current.currentTime = note.time;
            }}>{note.word}<span>{formatTime(note.time)}</span></button>
            <button type="button" aria-label={"Remove " + note.word} onClick={() => onRemove(note.id)}>×</button>
          </li>)}</ul>
          {selected && <div id="watch-context">
            <h3>Context</h3>
            <p id="watch-context-text">{selected.context}</p>
            {selected.translation && showRussian && <p id="watch-translation" lang="ru">{selected.translation}</p>}
          </div>}
          <details id="watch-options" hidden={!media?.tracks.ru && !notes.some(note => note.translation)}>
            <summary>Translation options</summary>
            <label><input type="checkbox" id="watch-show-russian" checked={showRussian} onChange={event => setShowRussian(event.target.checked)}/> Show Russian context</label>
          </details>
          <button type="button" id="watch-collect" aria-pressed={saved} onClick={onToggleFilm}>{saved ? "Remove from collection" : "Save to collection"}</button>
        </div>
      </aside>
    </div>
  </main>;
}
