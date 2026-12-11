import React, {useEffect, useRef, useState} from "react";
import {artwork, asset, isYouTubeUrl, levels as englishLevels, mediaDetails, watchLink} from "./media.js";
import {folderPath, MAX_UPLOAD_FOLDER_DEPTH} from "./upload-folders.js";

function FilmCard({film, catalog, href = watchLink(film), uploaded = false, onDelete}) {
  const info = uploaded ? mediaDetails(film, catalog) : film;
  const cover = artwork(uploaded ? (info?.cover || film.poster) : film.cover || film.image + ".jpg");
  const caption = uploaded && info?.seasons
    ? [info.genre, info.years, info.seasons + " seasons"].join(" · ")
    : !uploaded && film.image !== "the-dark-knight" ? info.genre + " · " + info.year : "";
  const card = <a className={"card" + (uploaded ? " upload-card" : "")} href={href}>
    {cover ? <img className={uploaded ? "upload-artwork" : undefined} src={cover} alt=""/> : <span className="upload-artwork" aria-hidden="true"/>}
    <span className="card-body">
      <span className="card-title">{film.title}{info?.level && <span className="badge" title={"Suggested English level " + info.level}>{info.level}</span>}</span>
      {caption && <small>{caption}</small>}
    </span>
  </a>;
  return onDelete ? <div className="video-card">
    {card}
    <CardActions title={film.title} group={uploaded ? "upload-actions" : "catalog-actions"}
      action={uploaded ? "Delete video" : "Delete from catalog"} onAction={() => onDelete(film)}/>
  </div> : card;
}

const matchesQuery = (film, query) => (film.title + " " + film.genre).toLowerCase().includes(query.trim().toLowerCase());

export function Home({onUpload, hidden, catalog}) {
  const {films, levels} = catalog;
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
        <p>{onUpload
          ? "Choose a film or upload your own. Click a phrase in the subtitles to hear it again, see the translation, and save it for later."
          : "Browse films by title, genre, or English level."}</p>
        <label className="search"><i className="lens"/>
          <input type="search" id="search" aria-label="Search films by title or genre"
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
      <div className="shelf"><div id="films">{ordered.map(film => <FilmCard key={film.image} film={film} href={onUpload ? undefined : "#/login"}/>)}</div>
        <button id="next" aria-label="Next film" hidden={matches.length < 2} onClick={() => setOffset((offset + 1) % matches.length)}>❯</button>
      </div>
      <p id="empty" hidden={matches.length > 0}>No films match your search.</p>
    </section>
    {onUpload && <section className="upload" aria-labelledby="upload-heading">
      <UploadForm home onUpload={onUpload}/>
      <figure><img src={asset("cinema.png")} alt="A viewer watching a black-and-white film in a cinema"/><figcaption>RE:CUE</figcaption></figure>
    </section>}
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

export function Catalog({query, hidden, catalog, canWatch, onDelete}) {
  const {films, genres, levels} = catalog;
  const [genre, setGenre] = useState("");
  const [level, setLevel] = useState("");
  const matches = films.filter(film => (!genre || film.genre === genre || film.genres.includes(genre)) &&
    (!level || film.level === level) && matchesQuery(film, query));
  return <main id="catalog-page" aria-label="Film catalog" hidden={hidden}>
    <div className="filters">
      <Filter id="genre-filter" label="Genre" values={genres} all="All genres" selected={genre} onSelect={setGenre}/>
      <Filter id="level-filter" label="English level" values={levels} all="All levels" selected={level} onSelect={setLevel}/>

    </div>
    <section className="catalog-results" aria-label="Films">
      <div className="catalog-grid">{matches.map(film =>
        <FilmCard key={film.image} film={film} href={canWatch ? undefined : "#/login"} onDelete={onDelete}/>)}</div>
      <p id="catalog-empty" role="status" hidden={matches.length > 0}>No films match these filters.</p>
    </section>
  </main>;
}

function UploadFolderForm({folders, onCreate}) {
  const [level, setLevel] = useState("");
  return <form className="upload-folder-form" onSubmit={event => {
    event.preventDefault();
    const {folderName, description} = event.currentTarget.elements;
    const name = folderName.value.trim();
    if (!name || folders.some(folder => folder.name.toLowerCase() === name.toLowerCase())) {
      folderName.setCustomValidity(name ? "A folder with this name already exists here." : "Enter a title.");
      folderName.reportValidity();
      return;
    }
    onCreate({name, description: description.value.trim(), level});
  }}>
    <label className="upload-folder-field">Title
      <input name="folderName" placeholder="Enter a title" maxLength={80} required
        onInput={event => event.currentTarget.setCustomValidity("")}/>
    </label>
    <label className="upload-folder-field">Description
      <input name="description" placeholder="Enter a description" maxLength={240}/>
    </label>
    <fieldset>
      <legend>Choose English level <small>Optional</small></legend>
      <div className="levels">{englishLevels.map(value =>
        <button key={value} type="button" aria-pressed={level === value}
          onClick={() => setLevel(current => current === value ? "" : value)}>{value}</button>
      )}</div>
    </fieldset>
    <button type="submit" className="upload-folder-confirm">Create folder</button>
  </form>;
}

function CardActions({title, group = "upload-actions", action, onAction}) {
  return <details className="card-menu" name={group}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary").focus();
    }}>
    <summary aria-label={`Options for ${title}`}>⋯</summary>
    <div className="options">
      <button type="button" onClick={event => {
        const menu = event.currentTarget.closest("details");
        menu.querySelector("summary").focus();
        menu.open = false;
        onAction();
      }}>{action}</button>
    </div>
  </details>;
}

function UploadFolderCard({folder, onOpen, onDelete}) {
  return <article className="card upload-folder-card">
    <button type="button" className="upload-folder-open" onClick={() => onOpen(folder.id)}>
      <span className="upload-folder-art" aria-hidden="true"/>
      <span className="upload-folder-name">{folder.name}</span>
      {(folder.description || folder.level) && <span className="upload-folder-meta">
        {folder.description && <small>{folder.description}</small>}
        {folder.level && <span className="badge" title={`English level ${folder.level}`}>{folder.level}</span>}
      </span>}
    </button>
    <CardActions title={folder.name} action="Delete folder" onAction={() => onDelete(folder)}/>
  </article>;
}

function UploadProgressCard({task, onPause, onResume, onCancel, onChoose}) {
  const uploadPercent = task.totalBytes ? Math.min(100, Math.floor((task.uploadedBytes || 0) * 100 / task.totalBytes)) : 0;
  const processingPercent = typeof task.processingProgress === "number" ? Math.max(0, Math.min(100, Math.floor(task.processingProgress))) : 0;
  const size = value => value < 1024 ** 3 ? (value / 1024 ** 2).toFixed(0) + " MB" : (value / 1024 ** 3).toFixed(2) + " GB";
  const stageLabels = {
    queued: "Queued for processing…",
    probing: "Inspecting video streams…",
    poster: "Generating cover image…",
    subtitles: "Extracting subtitles…",
    transcoding: "Processing video",
    finalizing: "Finalizing playback…"
  };
  const processingText = task.processingStage && stageLabels[task.processingStage]
    ? (processingPercent > 0 ? stageLabels[task.processingStage].replace(/…$/, "") + " · " + processingPercent + "%" : stageLabels[task.processingStage])
    : (processingPercent > 0 ? "Processing video · " + processingPercent + "%" : "Processing video and tracks…");
  const label = task.status === "processing" ? processingText
    : task.status === "paused" ? "Upload paused"
      : task.status === "failed" ? "Upload needs attention" : "Uploading video · " + uploadPercent + "%";
  const progressValue = task.status === "processing"
    ? (processingPercent > 0 ? processingPercent : undefined)
    : uploadPercent;
  return <article className="upload-progress-card" aria-label={task.title + ": " + label}>
    <div className="upload-progress-heading"><strong>{task.title}</strong><span>{label}</span></div>
    <progress max="100" value={progressValue} aria-label={label}/>
    {task.status === "processing"
      ? <small>Uploaded {size(task.totalBytes || 0)} · {processingPercent}%</small>
      : <small>{size(task.uploadedBytes || 0)} / {size(task.totalBytes || 0)}</small>}
    {task.error && <p role="alert">{task.error}</p>}
    <div className="upload-progress-actions">
      {task.status === "uploading" && <button type="button" onClick={() => onPause(task)}>Pause</button>}
      {task.needsFile && <label className="upload-progress-file">Choose the video file<input type="file" accept=".mp4,.mov,.mkv,.webm,.m4v,.avi,video/*"
        onChange={event => { const file = event.target.files?.[0]; if (file) onChoose(task, file); }}/></label>}
      {(task.status === "paused" || task.status === "failed") && <button type="button" onClick={() => onResume(task)}>
        {task.status === "paused" ? "Resume" : "Retry"}
      </button>}
      <button type="button" onClick={() => onCancel(task)}>Cancel</button>
    </div>
  </article>;
}

export function Uploads({uploads, tasks = [], request, onRequestHandled, onUpload, onPauseUpload, onResumeUpload, onChooseUpload, onCancelUpload, onDeleteUpload, catalog, folders,
  activeFolderId, onOpenFolder, onDialog, onCreateFolder, onDeleteFolder, guest}) {
  const [panel, setPanel] = useState(request ? "video" : null);
  const [formKey, setFormKey] = useState(0);
  const [title, setTitle] = useState(request?.title || "");
  const page = useRef(null);
  const toolbar = useRef(null);
  const uploadToggle = useRef(null);
  const folderToggle = useRef(null);
  useEffect(() => {
    const closeMenus = event => {
      for (const menu of page.current.querySelectorAll(".card-menu[open]")) {
        if (!menu.contains(event.target)) menu.open = false;
      }
    };
    document.addEventListener("pointerdown", closeMenus);
    return () => document.removeEventListener("pointerdown", closeMenus);
  }, []);
  useEffect(() => { if (request) onRequestHandled(); }, []);
  useEffect(() => {
    if (!panel) return;
    if (panel === "folder") toolbar.current.querySelector('[name="folderName"]')?.focus();
    if (panel === "video" && title) toolbar.current.querySelector("#uploads-title")?.focus();
    const close = event => { if (!toolbar.current.contains(event.target)) setPanel(null); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [panel, title]);
  const path = folderPath(folders, activeFolderId);
  const activeFolder = path.at(-1);
  const parentId = activeFolder?.id ?? null;
  const visibleFolders = folders.filter(folder => folder.parentId === parentId);
  const canCreateFolder = path.length < MAX_UPLOAD_FOLDER_DEPTH;
  const cards = activeFolder ? uploads.filter(item => item.folderId === activeFolder.id)
    : uploads.filter(item => !item.folderId).concat(catalog.examples.filter(example =>
      !uploads.some(item => item.title.toLowerCase() === example.title.toLowerCase())
    ));

  function togglePanel(next) {
    setPanel(current => current === next ? null : next);
  }

  function closePanel() {
    setPanel(null);
    (panel === "folder" ? folderToggle : uploadToggle).current?.focus();
  }

  function confirmDelete(folder) {
    setPanel(null);
    onDialog({
      title: "Delete folder",
      body: <div className="upload-folder-delete">
        <p>Delete “{folder.name}” and its subfolders? Any videos inside will move to the parent folder.</p>
        <div>
          <button type="button" onClick={() => onDialog(null)}>Cancel</button>
          <button type="button" onClick={() => { onDeleteFolder(folder); onDialog(null); }}>Delete folder</button>
        </div>
      </div>
    });
  }

  function openFolder(id) {
    setPanel(null);
    onOpenFolder(id);
  }

  return <main ref={page} id="uploads-page" aria-label="My uploads">
    <div ref={toolbar} className="upload-toolbar" onKeyDown={event => {
      if (event.key !== "Escape" || !panel) return;
      event.preventDefault();
      closePanel();
    }}>
      <button ref={uploadToggle} type="button" className="upload-toggle" aria-expanded={panel === "video"}
        aria-controls="upload-popover" onClick={() => togglePanel("video")}>
        <img src={asset("upload.png")} alt=""/>Upload a film
      </button>
      <div id="upload-popover" className="upload-popover" hidden={panel !== "video"}>
        {!guest && <UploadForm key={formKey} initialTitle={title} onUpload={async data => {
          await onUpload(data, parentId);
          if (toolbar.current?.querySelector("#upload-popover").contains(document.activeElement)) uploadToggle.current.focus();
          setPanel(current => current === "video" ? null : current);
          setTitle("");
          setFormKey(key => key + 1);
        }}/>}
      </div>
      {canCreateFolder && <div className="upload-folder-trigger">
        <button ref={folderToggle} type="button" className="upload-folder-toggle" aria-expanded={panel === "folder"}
          aria-controls="folder-popover" onClick={() => togglePanel("folder")}>
          <img src={asset("recue-create-folder-icon.png")} alt=""/>Create folder
        </button>
        <div id="folder-popover" className="upload-popover" hidden={panel !== "folder"}>
          {panel === "folder" && <UploadFolderForm folders={visibleFolders} onCreate={details => {
            onCreateFolder(details, parentId);
            closePanel();
          }}/>}
        </div>
      </div>}
    </div>
    <section className="uploads-results" aria-label="Videos">
      {activeFolder && <div className="upload-folder-heading" aria-label="Folder path">
        <button type="button" onClick={() => openFolder(null)}>My uploads</button>
        {path.slice(0, -1).map(folder => <React.Fragment key={folder.id}>
          <span aria-hidden="true">/</span>
          <button type="button" onClick={() => openFolder(folder.id)}>{folder.name}</button>
        </React.Fragment>)}
        <span aria-hidden="true">/</span>
        <h2>{activeFolder.name}</h2>
        <CardActions title={activeFolder.name} action="Delete folder" onAction={() => confirmDelete(activeFolder)}/>
      </div>}
      <div className="catalog-grid" id="uploads-grid">
        {tasks.filter(task => (task.folderId || null) === (parentId || null)).map(task => <UploadProgressCard key={task.id} task={task}
          onPause={onPauseUpload} onResume={onResumeUpload} onCancel={onCancelUpload} onChoose={onChooseUpload}/>) }
        {visibleFolders.map(folder => <UploadFolderCard key={folder.id} folder={folder} onOpen={openFolder} onDelete={confirmDelete}/>)}
        {cards.map(film => <FilmCard key={film.id} film={film} catalog={catalog} uploaded
          href={guest ? "#/register" : undefined} onDelete={!guest && film.url ? onDeleteUpload : undefined}/>)}
      </div>
      {activeFolder && !visibleFolders.length && !cards.length && !tasks.some(task => task.folderId === activeFolder.id) && <p className="upload-folder-empty">Upload a film to add it to this folder.</p>}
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
    const youtube = isLink && isYouTubeUrl(source);
    if ((!title && !youtube) || (isLink && !/^https?:\/\//i.test(source))) {
      setError(!title && !youtube ? "Enter a film title." : "Enter a YouTube or direct video link starting with http:// or https://.");
      form.elements[!title && !youtube ? "title" : "url"].focus();
      return;
    }
    setBusy(true);
    try {
      await onUpload({title, source, en: files.en, ru: files.ru});
      form.reset();
      setFiles({});
    } catch (problem) {
      setError(problem.message || "Could not process the selected files. Please try again.");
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
      <input id={id} name="title" placeholder={isLink ? "Optional for YouTube links" : "Enter a title"} defaultValue={initialTitle} required={!isLink}/>
      <label className="drop" id={home ? undefined : "uploads-drop"} hidden={isLink} onDragOver={event => event.preventDefault()} onDrop={drop}>
        <input type="file" name="video" accept=".mp4,.mov,.mkv,.webm,.m4v,.avi,video/*" aria-label="Video file" disabled={isLink} required={!isLink} onChange={fileChange}/>
        <img src={asset("upload.png")} alt=""/><span>{files.video?.name || "Choose a video or drop it here"}</span><small>MP4, MOV, MKV, WebM or AVI</small>
      </label>
      {!home && <div className="upload-link" hidden={!isLink}>
        <input type="url" name="url" aria-label="YouTube or direct video link" placeholder="Paste a YouTube or video link" disabled={!isLink} required={isLink}/>
        <button type="submit" aria-label="Add linked video" disabled={busy || !isLink}><img src={asset("upload.png")} alt=""/></button>
      </div>}
      {[["en", "English", "paperclip.png"], ["ru", "Russian", "plus.png"]].map(([name, language, icon]) => {
        return <label className="sub" key={name}>{language} subtitles <small>{files[name]?.name || "Optional"}</small>
          <input type="file" name={name} accept=".vtt,.srt" aria-label={language + " subtitles"} onChange={fileChange}/>
          <img src={asset(icon)} alt=""/>
        </label>;
      })}
      {home ? <div className="actions"><button type="submit" disabled={busy}>{busy ? "Starting…" : "Upload a film"}</button><a href="#/uploads">My uploads</a></div>
        : <button type="submit" className="upload-save" disabled={busy || isLink} hidden={isLink || !files.video}>{busy ? "Starting…" : "Upload a film"}</button>}
      {error && <p className="upload-error" role="alert">{error}</p>}
    </form>
  </>;
}
