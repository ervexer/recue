import {t} from "./i18n.js";
import React, {useEffect, useRef, useState} from "react";
import {artwork, asset, formatTime, isYouTubeUrl, levels as englishLevels, mediaDetails, watchLink} from "./media.js";
import {libraryVideos, matchesQuery} from "./library-search.js";
import {Playback} from "./playback.js";
import {folderPath, MAX_UPLOAD_FOLDER_DEPTH} from "./upload-folders.js";

function FilmCard({film, catalog, href = watchLink(film), uploaded = false, actions = false, onDelete, onMove}) {
  const playback = React.useContext(Playback);
  const {watched, position} = playback.get(film);
  const info = uploaded ? mediaDetails(film, catalog) : film;
  const cover = artwork(uploaded ? (info?.cover || film.poster) : film.cover || film.image + ".jpg");
  const caption = uploaded && info?.seasons
    ? [t(info.genre), info.years, info.seasons + " " + t("seasons")].join(" · ")
    : !uploaded && film.image !== "the-dark-knight" ? t(info.genre) + " · " + info.year : "";
  const removal = !uploaded ? t("Delete from catalog")
    : film.type === "series" || film.seasons ? t("Remove from My uploads") : t("Delete video");
  const card = <a className={"card" + (uploaded ? " upload-card" : "")} href={href}>
    {cover ? <img loading="lazy" decoding="async" className={uploaded ? "upload-artwork" : undefined} src={cover} alt=""/> : <span className="upload-artwork" aria-hidden="true"/>}
    {watched ? <span className="watched-tag">{t("✓ Watched")}</span> : position > 0 && <span className="watched-tag">▶ {formatTime(position / 1000)}</span>}
    <span className="card-body">
      <span className="card-title">{film.title}{info?.level && <span className="badge" title={t("Suggested English level") + " " + info.level}>{info.level}</span>}</span>
      {caption && <small>{caption}</small>}
    </span>
  </a>;
  return actions && playback.enabled ? <div className="video-card">
    {card}
    <CardActions title={film.title} group={uploaded ? "upload-actions" : "catalog-actions"}
      watched={Boolean(watched)} onWatch={() => playback.save(film, 0, !watched)}
      onMove={onMove && (() => onMove(film))}
      action={removal} onAction={onDelete && (() => onDelete(film))}/>
  </div> : card;
}

export function Home({uploads, preferred, onUpload, hidden, catalog}) {
  const {films, levels} = catalog;
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");
  const [highlight, setHighlight] = useState(preferred);
  useEffect(() => { if (!level) setHighlight(preferred); }, [preferred]);
  const playback = React.useContext(Playback);
  const all = hidden ? [] : [...films, ...catalog.examples, ...uploads];
  // An admin can see both a private upload and the catalog entry published from it.
  const seen = new Set();
  const continuing = all.filter(item => playback.get(item).position > 0 && !playback.get(item).watched)
    .sort((a, b) => playback.get(b).modified - playback.get(a).modified)
    .filter(item => {
      const key = item.url?.match(/\/media\/([a-f0-9]{32})\//)?.[1] || item.id || item.image;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const interests = new Set(all.filter(item => playback.get(item).watched || playback.get(item).position)
    .flatMap(item => item.genres || [item.genre]));
  const score = film => (film.level === preferred ? 3 : 0) + (film.url ? 1 : 0)
    + film.genres.filter(genre => interests.has(genre)).length;
  const [offset, setOffset] = useState(0);
  const recommendations = useRef(null);
  const matches = hidden ? [] : films.filter(film => (!level || level === film.level) && matchesQuery(film, query))
    .filter(film => query || level || (!playback.get(film).watched && !playback.get(film).position))
    .sort((a, b) => score(b) - score(a));
  const ordered = matches.slice(offset).concat(matches.slice(0, offset));
  return <main id="home-page" hidden={hidden}>
    <section className="hero">
      <img loading={hidden ? "lazy" : "eager"} fetchPriority={hidden ? "low" : "high"} className="poster" src={asset("hero.png")} alt="Did you catch that? RE:CUE / English through film"/>
      <div className="intro">
        <h1>{t("Learn English through the films you watch and the lines you want to remember")}</h1>
        <p>{onUpload
          ? t("Choose a film or upload your own. Click a phrase in the subtitles to hear it again, see the translation, and save it for later.")
          : t("Browse films by title, genre, or English level.")}</p>
        <label className="search"><i className="lens"/>
          <input type="search" id="search" aria-label={t("Search films by title or genre")}
            placeholder={t("Search films by title or genre")} value={query} onChange={event => {
              setQuery(event.target.value);
              setHighlight(level);
              setOffset(0);
            }} onKeyDown={event => { if (event.key === "Enter") recommendations.current.scrollIntoView(); }}/>
        </label>
        <div className="levels" aria-label={t("English level")}><span>{t("English level")}</span>{levels.map(value =>
          <button key={value} aria-pressed={highlight === value} onClick={() => {
            const next = level === value ? "" : value;
            setLevel(next);
            setHighlight(next);
            setOffset(0);
          }}>{value}</button>)}</div>
      </div>
    </section>
    {continuing.length > 0 && !query && !level && <section className="continue-section">
      <div className="section-heading"><h2>{t("Continue watching")}</h2></div>
      <div className="continue-films">{continuing.map(film =>
        <FilmCard key={watchLink(film)} film={film} catalog={catalog} uploaded={!film.image}/>)}</div>
    </section>}
    <section id="catalog" ref={recommendations}>
      <div className="section-heading"><h2>{t("Recommended for you")}</h2><a id="all" href="#/catalog">{t("Catalog")} <span aria-hidden="true">⟶</span></a></div>
      <div className="shelf"><div id="films">{ordered.map(film => <FilmCard key={film.image} film={film} href={onUpload ? undefined : "#/login"}/>)}</div>
        <button id="next" aria-label={t("Next film")} hidden={matches.length < 2} onClick={() => setOffset((offset + 1) % matches.length)}>❯</button>
      </div>
      <p id="empty" hidden={matches.length > 0}>{t("No films match your search.")}</p>
    </section>
    {onUpload && <section className="upload" aria-labelledby="upload-heading">
      <UploadForm home onUpload={onUpload}/>
      <figure><img loading="lazy" decoding="async" src={asset("cinema.png")} alt="A viewer watching a black-and-white film in a cinema"/><figcaption>RE:CUE</figcaption></figure>
    </section>}
  </main>;
}

export function Filter({id, label, values, all, selected, onSelect}) {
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
    <summary ref={summary} aria-label={selected ? t(label) + ", " + t(selected) : t(label)}>{t(selected || label)}</summary>
    <div className="options" role="group" aria-label={t(label)}>{["", ...values].map(value =>
      <button type="button" key={value} aria-pressed={selected === value} onClick={() => {
        onSelect(value);
        close();
      }}>{t(value || all)}</button>)}</div>
  </details>;
}

export function Catalog({query, hidden, catalog, canWatch, onDelete}) {
  const {films, genres, levels} = catalog;
  const [genre, setGenre] = useState("");
  const [level, setLevel] = useState("");
  const matches = hidden ? [] : films.filter(film => (!genre || film.genre === genre || film.genres.includes(genre)) &&
    (!level || film.level === level) && matchesQuery(film, query));
  return <main id="catalog-page" aria-label={t("Film catalog")} hidden={hidden}>
    <div className="filters">
      <Filter id="genre-filter" label="Genre" values={genres} all="All genres" selected={genre} onSelect={setGenre}/>
      <Filter id="level-filter" label="English level" values={levels} all="All levels" selected={level} onSelect={setLevel}/>

    </div>
    <section className="catalog-results" aria-label={t("Films")}>
      <div className="catalog-grid">{matches.map(film =>
        <FilmCard key={film.image} film={film} actions href={canWatch ? undefined : "#/login"} onDelete={onDelete}/>)}</div>
      <p id="catalog-empty" role="status" hidden={matches.length > 0}>{t("No films match these filters.")}</p>
    </section>
  </main>;
}

function UploadFolderForm({folders, onCreate}) {
  const [level, setLevel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <form className="upload-folder-form" onSubmit={async event => {
    event.preventDefault();
    const {folderName, description} = event.currentTarget.elements;
    const name = folderName.value.trim();
    if (!name || folders.some(folder => folder.name.toLowerCase() === name.toLowerCase())) {
      folderName.setCustomValidity(name ? t("A folder with this name already exists here.") : t("Enter a title."));
      folderName.reportValidity();
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await onCreate({name, description: description.value.trim(), level});
    } catch (error) {
      setError(t(error.message));
      setBusy(false);
    }
  }}>
    <label className="upload-folder-field">{t("Title")}
      <input name="folderName" placeholder={t("Enter a title")} maxLength={80} required
        onInput={event => event.currentTarget.setCustomValidity("")}/>
    </label>
    <label className="upload-folder-field">{t("Description")}
      <input name="description" placeholder={t("Enter a description")} maxLength={240}/>
    </label>
    <fieldset>
      <legend>{t("Choose English level")} <small>{t("Optional")}</small></legend>
      <div className="levels">{englishLevels.map(value =>
        <button key={value} type="button" aria-pressed={level === value}
          onClick={() => setLevel(current => current === value ? "" : value)}>{value}</button>
      )}</div>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={busy} className="upload-folder-confirm">{t("Create folder")}</button>
  </form>;
}

function LibraryIcon({name}) {
  const paths = {
    folder: "M2 7V5a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7Zm0 2h20",
    move: "M10 20H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v2m-9 5h9m-4-4 4 4-4 4",
    remove: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
    watched: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
    check: "m4 12 5 5L20 6",
    add: "M5 12h14M12 5v14",
    home: "m2 11 10-8 10 8M5 9v12h14V9"
  };
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]}/>
  </svg>;
}

function CardActions({title, watched, onWatch, group = "upload-actions", action, onAction, onMove}) {
  function run(event, handler) {
    const menu = event.currentTarget.closest("details");
    menu.querySelector("summary").focus();
    menu.open = false;
    handler();
  }
  return <details className="card-menu" name={group}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}
    onToggle={event => {
      const menu = event.currentTarget;
      if (!menu.open) return;
      const options = menu.querySelector(".options");
      options.style.translate = "";
      const rect = options.getBoundingClientRect();
      if (rect.left < 8) options.style.translate = (8 - rect.left) + "px";
    }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary").focus();
    }}>
    <summary aria-label={t("Options for") + " " + title}>⋯</summary>
    <div className="options">
      {onWatch && <button type="button" onClick={event => run(event, onWatch)}>
        <LibraryIcon name="watched"/>{watched ? t("Mark as unwatched") : t("Mark as watched")}
      </button>}
      {onMove && <button type="button" onClick={event => run(event, onMove)}>
        <LibraryIcon name="move"/>{t("Move to folder")}
      </button>}
      {onAction && <button type="button" className="is-destructive" onClick={event => run(event, onAction)}>
        <LibraryIcon name="remove"/>{action}
      </button>}
    </div>
  </details>;
}

export function MoveVideo({film, folders, onCreate, onMove, onCancel}) {
  const current = film.folderId ?? null;
  const [destination, select] = useState(current);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [choices, setChoices] = useState(folders);
  const path = folderPath(choices, destination);
  const canCreate = path.length < MAX_UPLOAD_FOLDER_DEPTH;
  const tree = [];
  function appendChildren(parent, depth) {
    for (const folder of choices) {
      if (folder.parentId !== parent) continue;
      tree.push({...folder, depth});
      appendChildren(folder.id, depth + 1);
    }
  }
  appendChildren(null, 1);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      let id = destination;
      if (creating && canCreate) {
        const name = event.currentTarget.elements.newFolder.value.trim();
        if (!name) throw new Error("Enter a title.");
        const folder = await onCreate({name, description: "", level: ""}, destination);
        setChoices(previous => [...previous, folder]);
        select(folder.id);
        setCreating(false);
        id = folder.id;
      }
      if (id !== current) await onMove(id);
    } catch (problem) {
      setError(t(problem.message));
      setBusy(false);
    }
  }
  return <form className="move-video" onSubmit={submit}>
    <p className="move-title">{film.title}</p>
    <div className="move-folders" role="group" aria-label={t("Folders")}>
      {[{id: null, name: t("My uploads"), depth: 0}, ...tree].map(folder =>
        <button key={folder.id ?? "root"} type="button" disabled={busy} style={{"--depth": folder.depth}}
          aria-pressed={destination === folder.id} onClick={() => {
            select(folder.id);
            setError("");
            if (folder.depth >= MAX_UPLOAD_FOLDER_DEPTH) setCreating(false);
          }}>
          <LibraryIcon name={folder.id ? "folder" : "home"}/>
          <span>{folder.name}</span>
          {current === folder.id && <small>{t("Current")}</small>}
          {destination === folder.id && <LibraryIcon name="check"/>}
        </button>)}
    </div>
    {canCreate && <button type="button" className="move-create" aria-expanded={creating}
      disabled={busy} onClick={() => setCreating(!creating)}><LibraryIcon name="add"/>{t("Create folder")}</button>}
    {creating && canCreate && <input name="newFolder" autoFocus required maxLength={80} disabled={busy}
      aria-label={t("Title")} placeholder={t("Enter a title")}/>}
    {error && <p role="alert">{error}</p>}
    <div className="move-actions">
      <button type="button" disabled={busy} onClick={onCancel}>{t("Cancel")}</button>
      <button type="submit" disabled={busy || (destination === current && !creating)}>
        {creating ? t("Create and move") : t("Move")}
      </button>
    </div>
  </form>;
}

function UploadFolderCard({folder, onOpen, onDelete, videos, subfolders}) {
  return <article className="upload-folder-card">
    <button type="button" className="upload-folder-open" onClick={() => onOpen(folder.id)}>
      <svg className="upload-folder-art" viewBox="0 0 64 54" aria-hidden="true">
        <path fill="currentColor" d="M3 10a6 6 0 0 1 6-6h15l8 7h22a6 6 0 0 1 6 6v27H3Z"/>
        <rect x="9" y="15" width="46" height="25" rx="3" fill="#fff" opacity=".88"/>
        <path fill="var(--folder-front)" d="M2 25q-.4-5 5-5h50q5.4 0 5 5l-3 20q-.6 5-6 5H11q-5.4 0-6-5Z"/>
        <path d="m29 29 10 6-10 6Z" fill="var(--folder-play)" stroke="var(--folder-play)" strokeLinejoin="round"/>
      </svg>
      <span className="upload-folder-info">
        <span className="upload-folder-name">{folder.name}</span>
        {folder.description && <span className="upload-folder-description">{folder.description}</span>}
        <span className="upload-folder-meta">
          {folder.level && <span className="badge">{folder.level}</span>}
          <span>{t("Videos")} · {videos}</span>
          {subfolders > 0 && <span>{t("Folders")} · {subfolders}</span>}
        </span>
      </span>
    </button>
    <CardActions title={folder.name} action={t("Delete folder")} onAction={() => onDelete(folder)}/>
  </article>;
}

function UploadProgressCard({task, onPause, onResume, onCancel, onChoose}) {
  const uploadPercent = task.totalBytes ? Math.min(100, Math.floor((task.uploadedBytes || 0) * 100 / task.totalBytes)) : 0;
  const processingPercent = typeof task.processingProgress === "number" ? Math.max(0, Math.min(100, Math.floor(task.processingProgress))) : 0;
  const size = value => value < 1024 ** 3 ? (value / 1024 ** 2).toFixed(0) + " MB" : (value / 1024 ** 3).toFixed(2) + " GB";
  const stageLabels = {
    queued: t("Queued for processing…"),
    probing: t("Inspecting video streams…"),
    poster: t("Generating cover image…"),
    subtitles: t("Extracting subtitles…"),
    transcoding: t("Processing video"),
    finalizing: t("Finalizing playback…")
  };
  const processingText = task.processingStage && stageLabels[task.processingStage]
    ? (processingPercent > 0 ? stageLabels[task.processingStage].replace(/…$/, "") + " · " + processingPercent + "%" : stageLabels[task.processingStage])
    : (processingPercent > 0 ? t("Processing video") + " · " + processingPercent + "%" : t("Processing video and tracks…"));
  const label = task.status === "processing" ? processingText
    : task.status === "paused" ? t("Upload paused")
      : task.status === "failed" ? t("Upload needs attention") : t("Uploading video") + " · " + uploadPercent + "%";
  const progressValue = task.status === "processing"
    ? (processingPercent > 0 ? processingPercent : undefined)
    : uploadPercent;
  return <article className="upload-progress-card" aria-label={task.title + ": " + label}>
    <div className="upload-progress-heading"><strong>{task.title}</strong><span>{label}</span></div>
    <progress max="100" value={progressValue} aria-label={label}/>
    {task.status === "processing"
      ? <small>{t("Uploaded")} {size(task.totalBytes || 0)} · {processingPercent}%</small>
      : <small>{size(task.uploadedBytes || 0)} / {size(task.totalBytes || 0)}</small>}
    {task.error && <p role="alert">{task.error}</p>}
    <div className="upload-progress-actions">
      {task.status === "uploading" && <button type="button" onClick={() => onPause(task)}>{t("Pause")}</button>}
      {task.needsFile && <label className="upload-progress-file">{t("Choose the video file")}<input type="file" accept=".mp4,.mov,.mkv,.webm,.m4v,.avi,video/*"
        onChange={event => { const file = event.target.files?.[0]; if (file) onChoose(task, file); }}/></label>}
      {(task.status === "paused" || task.status === "failed") && <button type="button" disabled={task.needsFile} onClick={() => onResume(task)}>
        {task.status === "paused" ? t("Resume") : t("Retry")}
      </button>}
      <button type="button" onClick={() => onCancel(task)}>{t("Cancel")}</button>
    </div>
  </article>;
}

export function Uploads({uploads, tasks = [], request, onRequestHandled, onUpload, onPauseUpload, onResumeUpload, onChooseUpload, onCancelUpload, onDeleteUpload, onMoveUpload, catalog, folders,
  activeFolderId, onOpenFolder, onCreateFolder, onDeleteFolder, guest}) {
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
  const videos = libraryVideos(uploads, catalog.examples);
  const cards = videos.filter(item => (item.folderId ?? null) === parentId);
  const videoCounts = new Map();
  const folderCounts = new Map();
  for (const {folderId} of [...videos, ...tasks]) videoCounts.set(folderId, (videoCounts.get(folderId) || 0) + 1);
  for (const folder of folders) folderCounts.set(folder.parentId, (folderCounts.get(folder.parentId) || 0) + 1);

  function togglePanel(next) {
    setPanel(current => current === next ? null : next);
  }

  function closePanel() {
    setPanel(null);
    (panel === "folder" ? folderToggle : uploadToggle).current?.focus();
  }

  function confirmDelete(folder) {
    setPanel(null);
    onDeleteFolder(folder);
  }

  function openFolder(id) {
    setPanel(null);
    onOpenFolder(id);
  }

  return <main ref={page} id="uploads-page" aria-label={t("My uploads")}>
    <div ref={toolbar} className="upload-toolbar" onKeyDown={event => {
      if (event.key !== "Escape" || !panel) return;
      event.preventDefault();
      closePanel();
    }}>
      <button ref={uploadToggle} type="button" className="upload-toggle" aria-expanded={panel === "video"}
        aria-controls="upload-popover" onClick={() => togglePanel("video")}>
        <img src={asset("upload.png")} alt=""/>{t("Upload a film")}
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
          <img src={asset("recue-create-folder-icon.png")} alt=""/>{t("Create folder")}
        </button>
        <div id="folder-popover" className="upload-popover" hidden={panel !== "folder"}>
          {panel === "folder" && <UploadFolderForm folders={visibleFolders} onCreate={async details => {
            await onCreateFolder(details, parentId);
            closePanel();
          }}/>}
        </div>
      </div>}
    </div>
    <section className="uploads-results" aria-label={t("Videos")}>
      {activeFolder && <div className="upload-folder-heading" aria-label={t("Folder path")}>
        <button type="button" onClick={() => openFolder(null)}>{t("My uploads")}</button>
        {path.slice(0, -1).map(folder => <React.Fragment key={folder.id}>
          <span aria-hidden="true">/</span>
          <button type="button" onClick={() => openFolder(folder.id)}>{folder.name}</button>
        </React.Fragment>)}
        <span aria-hidden="true">/</span>
        <h2>{activeFolder.name}</h2>
        <CardActions title={activeFolder.name} action={t("Delete folder")} onAction={() => confirmDelete(activeFolder)}/>
      </div>}
      {visibleFolders.length > 0 && <section className="upload-folders" aria-label={t("Folders")}>
        {visibleFolders.map(folder =>
          <UploadFolderCard key={folder.id} folder={folder} onOpen={openFolder} onDelete={confirmDelete}
            videos={videoCounts.get(folder.id) || 0} subfolders={folderCounts.get(folder.id) || 0}/>)}

      </section>}
      <div className="catalog-grid" id="uploads-grid">
        {tasks.filter(task => (task.folderId || null) === (parentId || null)).map(task => <UploadProgressCard key={task.id} task={task}
          onPause={onPauseUpload} onResume={onResumeUpload} onCancel={onCancelUpload} onChoose={onChooseUpload}/>) }
        {cards.map(film => <FilmCard key={film.id} film={film} catalog={catalog} actions uploaded
          href={guest ? "#/register" : undefined} onDelete={!guest ? onDeleteUpload : undefined} onMove={!guest ? onMoveUpload : undefined}/>)}
      </div>
      {!visibleFolders.length && !cards.length && !tasks.some(task => (task.folderId ?? null) === parentId) &&
        <p className="upload-folder-empty">{activeFolder ? t("Upload a film to add it to this folder.") : t("No videos yet.")}</p>}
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
      setError(!title && !youtube ? t("Enter a film title.") : t("Enter a YouTube or direct video link starting with http:// or https://."));
      form.elements[!title && !youtube ? "title" : "url"].focus();
      return;
    }
    setBusy(true);
    try {
      await onUpload({title, source, en: files.en, ru: files.ru});
      form.reset();
      setFiles({});
    } catch (problem) {
      setError(t(problem.message) || "Could not process the selected files. Please try again.");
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
    {!home && <div className="upload-modes" role="group" aria-label={t("Video source")}>{[["file", "Upload"], ["link", "Link"]].map(([value, label]) =>
      <button type="button" key={value} data-source={value} aria-pressed={mode === value} onClick={() => {
        setMode(value);
        setError("");
      }}>{t(label)}</button>)}</div>}
    <form id={home ? "upload-form" : "uploads-form"} onSubmit={submit} onInput={() => setError("")}>
      {home && <><h2 id="upload-heading">{t("Upload a film")}</h2><p>{t("Watch your video with subtitles and save phrases as you go.")}</p></>}
      <label className="title-label" htmlFor={id}>{t("Film title")}</label>
      <input id={id} name="title" placeholder={isLink ? t("Optional for YouTube links") : t("Enter a title")} defaultValue={initialTitle} required={!isLink}/>
      <label className="drop" id={home ? undefined : "uploads-drop"} hidden={isLink} onDragOver={event => event.preventDefault()} onDrop={drop}>
        <input type="file" name="video" accept=".mp4,.mov,.mkv,.webm,.m4v,.avi,video/*" aria-label={t("Video file")} disabled={isLink} required={!isLink} onChange={fileChange}/>
        <img src={asset("upload.png")} alt=""/><span>{files.video?.name || t("Choose a video or drop it here")}</span><small>{t("MP4, MOV, MKV, WebM or AVI")}</small>
      </label>
      {!home && <div className="upload-link" hidden={!isLink}>
        <input type="url" name="url" aria-label={t("YouTube or direct video link")} placeholder={t("Paste a YouTube or video link")} disabled={!isLink} required={isLink}/>
        <button type="submit" aria-label={t("Add linked video")} disabled={busy || !isLink}><img src={asset("upload.png")} alt=""/></button>
      </div>}
      {[["en", "English", "paperclip.png"], ["ru", "Russian", "plus.png"]].map(([name, language, icon]) => {
        return <label className="sub" key={name}>{t(language + " subtitles")} <small>{files[name]?.name || t("Optional")}</small>
          <input type="file" name={name} accept=".vtt,.srt" aria-label={t(language + " subtitles")} onChange={fileChange}/>
          <img src={asset(icon)} alt=""/>
        </label>;
      })}
      {home ? <div className="actions"><button type="submit" disabled={busy}>{busy ? t("Starting…") : t("Upload a film")}</button><a href="#/uploads">{t("My uploads")}</a></div>
        : <button type="submit" className="upload-save" disabled={busy || isLink} hidden={isLink || !files.video}>{busy ? t("Starting…") : t("Upload a film")}</button>}
      {error && <p className="upload-error" role="alert">{error}</p>}
    </form>
  </>;
}
