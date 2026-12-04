import React, {useEffect, useRef, useState} from "react";
import {asset, examples, films, genres, levels, mediaDetails, watchLink} from "./media.js";

function FilmCard({film, uploaded = false}) {
  const info = uploaded ? mediaDetails(film) : film;
  const cover = uploaded ? info?.cover : film.image + ".jpg";
  const caption = uploaded && info?.seasons
    ? [info.genre, info.years, info.seasons + " seasons"].join(" · ")
    : !uploaded && film.image !== "the-dark-knight" ? info.genre + " · " + info.year : "";
  return <a className={"card" + (uploaded ? " upload-card" : "")} href={watchLink(film)}>
    {cover ? <img className={uploaded ? "upload-artwork" : undefined} src={asset(cover)} alt=""/> : <span className="upload-artwork" aria-hidden="true"/>}
    <span className="card-body">
      <span className="card-title">{film.title}{info?.level && <span className="badge" title={"Suggested English level " + info.level}>{info.level}</span>}</span>
      {caption && <small>{caption}</small>}
    </span>
  </a>;
}

const matchesQuery = (film, query) => (film.title + " " + film.genre).toLowerCase().includes(query.trim().toLowerCase());

export function Home({searchRef, onUpload, hidden}) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const [highlight, setHighlight] = useState("B1");
  const [offset, setOffset] = useState(0);
  const recommendations = useRef(null);
  const matches = films.filter(film => (!level || level === film.level) && matchesQuery(film, query));
  const ordered = matches.slice(offset).concat(matches.slice(0, offset));
  return <main id="home-page" hidden={hidden}>
    <section className="hero">
      <img className="poster" src={asset("hero.png")} alt="Did you catch that? RE:CUE / English through film"/>
      <div className="intro">
        <h1>Learn English through the films you watch and the lines you want remember</h1>
        <p>Choose a film or upload your own. Click a phrase in the subtitles to hear it again, see the translation, and save it for later.</p>
        <label className="search"><i className="lens"/>
          <input ref={searchRef} type="search" id="search" aria-label="Search films by title or genre"
            placeholder="Search films by title or genre" value={query} onChange={event => {
              setQuery(event.target.value);
              setHighlight(level);
              setOffset(0);
            }} onKeyDown={event => { if (event.key === "Enter") recommendations.current.scrollIntoView(); }}/>
        </label>
        <div className="levels" aria-label="English level"><span>English level</span>{levels.map(value =>
          <button key={value} aria-pressed={highlight === value} onClick={() => {
            const next = level === value ? "" : value;
            setLevel(next);
            setHighlight(next);
            setOffset(0);
          }}>{value}</button>)}</div>
      </div>
    </section>
    <section id="catalog" ref={recommendations}>
      <div className="section-heading"><h2>Films recommendations</h2><a id="all" href="#/catalog">Catalog <span aria-hidden="true">⟶</span></a></div>
      <div className="shelf"><div id="films">{ordered.map(film => <FilmCard key={film.image} film={film}/>)}</div>
        <button id="next" aria-label="Next film" hidden={matches.length < 2} onClick={() => setOffset((offset + 1) % matches.length)}>❯</button>
      </div>
      <p id="empty" hidden={matches.length > 0}>No films match your search.</p>
    </section>
    <section className="upload" aria-labelledby="upload-heading">
      <UploadForm home onUpload={onUpload}/>
      <figure><img src={asset("cinema.png")} alt="A viewer watching a black-and-white film in a cinema"/><figcaption>RE:CUE</figcaption></figure>
    </section>
  </main>;
}

function Filter({id, label, values, all, selected, onSelect}) {
  const ref = useRef(null);
  const summary = useRef(null);
  useEffect(() => {
    const close = event => { if (!ref.current.contains(event.target)) ref.current.open = false; };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  function close() {
    ref.current.open = false;
    summary.current.focus();
  }
  return <details ref={ref} className="filter" id={id} name="catalog-filter"
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) ref.current.open = false; }}
    onKeyDown={event => { if (event.key === "Escape") close(); }}>
    <summary ref={summary} aria-label={selected ? label + ", " + selected : label}>{selected || label}</summary>
    <div className="options" role="group" aria-label={label}>{["", ...values].map(value =>
      <button type="button" key={value} aria-pressed={selected === value} onClick={() => {
        onSelect(value);
        close();
      }}>{value || all}</button>)}</div>
  </details>;
}

export function Catalog({showSearch, searchRequest, hidden}) {
  const [genre, setGenre] = useState("");
  const [level, setLevel] = useState("");
  const [query, setQuery] = useState("");
  const input = useRef(null);
  useEffect(() => {
    if (!hidden && showSearch && searchRequest) input.current.focus();
  }, [hidden, showSearch, searchRequest]);
  const matches = films.filter(film => (!genre || film.genre === genre || film.genres.includes(genre)) &&
    (!level || film.level === level) && matchesQuery(film, query));
  return <main id="catalog-page" aria-label="Film catalog" hidden={hidden}>
    <div className="filters">
      <Filter id="genre-filter" label="Genre" values={genres} all="All genres" selected={genre} onSelect={setGenre}/>
      <Filter id="level-filter" label="English level" values={levels} all="All levels" selected={level} onSelect={setLevel}/>
      <input ref={input} type="search" id="catalog-search" aria-label="Search the catalog" placeholder="Search films by title or genre"
        hidden={!showSearch} value={query} onChange={event => setQuery(event.target.value)}/>
    </div>
    <section className="catalog-results" aria-label="Films">
      <div className="catalog-grid">{matches.map(film => <FilmCard key={film.image} film={film}/>)}</div>
      <p id="catalog-empty" role="status" hidden={matches.length > 0}>No films match these filters.</p>
    </section>
  </main>;
}

export function Uploads({uploads, request, onRequestHandled, onUpload}) {
  const [open, setOpen] = useState(Boolean(request));
  const [formKey, setFormKey] = useState(0);
  const [title, setTitle] = useState(request?.title || "");
  const toolbar = useRef(null);
  const toggle = useRef(null);
  useEffect(() => { if (request) onRequestHandled(); }, []);
  useEffect(() => {
    if (!open) return;
    if (title) toolbar.current.querySelector("#uploads-title")?.focus();
    const close = event => { if (!toolbar.current.contains(event.target)) setOpen(false); };
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [open, title]);
  const cards = uploads.concat(examples.filter(example => !uploads.some(item => item.title.toLowerCase() === example.title.toLowerCase())));
  return <main id="uploads-page" aria-label="My uploads">
    <div ref={toolbar} className="upload-toolbar" onKeyDown={event => {
      if (event.key !== "Escape" || !open) return;
      setOpen(false);
      toggle.current.focus();
    }}>
      <button ref={toggle} className="upload-toggle" aria-expanded={open} aria-controls="upload-popover" onClick={() => setOpen(!open)}>
        <img src={asset("upload.png")} alt=""/>Upload a film
      </button>
      <div id="upload-popover" hidden={!open}>
        <UploadForm key={formKey} initialTitle={title} onUpload={async data => {
          await onUpload(data);
          setOpen(false);
          setTitle("");
          setFormKey(key => key + 1);
          toggle.current.focus();
        }}/>
      </div>
    </div>
    <section className="uploads-results" aria-label="Videos">
      <div className="catalog-grid" id="uploads-grid">{cards.map(film => <FilmCard key={film.id} film={film} uploaded/>)}</div>
    </section>
  </main>;
}

function UploadForm({home = false, initialTitle = "", onUpload}) {
  const [mode, setMode] = useState("file");
  const [files, setFiles] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isLink = mode === "link";
  const id = home ? "title" : "uploads-title";

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const title = form.elements.title.value.trim();
    const source = isLink ? form.elements.url.value.trim() : files.video;
    if (!title || (isLink && !/^https?:\/\//i.test(source))) {
      setError(!title ? "Enter a film title." : "Enter a direct video link starting with http:// or https://.");
      form.elements[!title ? "title" : "url"].focus();
      return;
    }
    setBusy(true);
    try {
      await onUpload({title, source, en: files.en, ru: files.ru});
      form.reset();
      setFiles({});
    } catch {
      setError("Could not read the selected files. Please select them again.");
    } finally {
      setBusy(false);
    }
  }

  function fileChange(event) {
    const {name, files: selected} = event.target;
    setFiles(current => ({...current, [name]: selected[0]}));
  }

  function drop(event) {
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (!file) return;
    const selection = new DataTransfer();
    selection.items.add(file);
    event.currentTarget.querySelector("input").files = selection.files;
    setFiles(current => ({...current, video: file}));
    setError("");
  }

  return <>
    {!home && <div className="upload-modes" role="group" aria-label="Video source">{[["file", "Upload"], ["link", "Link"]].map(([value, label]) =>
      <button type="button" key={value} data-source={value} aria-pressed={mode === value} onClick={() => {
        setMode(value);
        setError("");
      }}>{label}</button>)}</div>}
    <form id={home ? "upload-form" : "uploads-form"} onSubmit={submit} onInput={() => setError("")}>
      {home && <><h2 id="upload-heading">Upload a film</h2><p>Watch your video with subtitles and save phrases as you go.</p></>}
      <label className="title-label" htmlFor={id}>Film title</label>
      <input id={id} name="title" placeholder="Enter a title" defaultValue={initialTitle} required/>
      <label className="drop" id={home ? undefined : "uploads-drop"} hidden={isLink} onDragOver={event => event.preventDefault()} onDrop={drop}>
        <input type="file" name="video" accept=".mp4,.mov,.mkv,video/*" aria-label="Video file" disabled={isLink} required={!isLink} onChange={fileChange}/>
        <img src={asset("upload.png")} alt=""/><span>{files.video?.name || "Choose a video or drop it here"}</span><small>MP4, MOV or MKV</small>
      </label>
      {!home && <div className="upload-link" hidden={!isLink}>
        <input type="url" name="url" aria-label="Direct video link" placeholder="Paste a video link" disabled={!isLink} required={isLink}/>
        <button type="submit" aria-label="Add linked video" disabled={busy || !isLink}><img src={asset("upload.png")} alt=""/></button>
      </div>}
      {[["en", "English", "paperclip.png"], ["ru", "Russian", "plus.png"]].map(([name, language, icon]) => {
        const required = name === "en" && !isLink;
        return <label className="sub" key={name}>{language} subtitles <small>{files[name]?.name || (required ? "Required" : "Optional")}</small>
          <input type="file" name={name} accept=".vtt,.srt" aria-label={language + " subtitles"} required={required} onChange={fileChange}/>
          <img src={asset(icon)} alt=""/>
        </label>;
      })}
      {home ? <div className="actions"><button type="submit" disabled={busy}>Upload a film</button><a href="#/uploads">My uploads</a></div>
        : <button type="submit" className="upload-save" disabled={busy || isLink} hidden={isLink || !files.video}>Upload a film</button>}
      {error && <p className="upload-error" role="alert">{error}</p>}
    </form>
  </>;
}
