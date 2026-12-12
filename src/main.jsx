import React, {useEffect, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {asset, createUpload, createUploadSession, deleteUpload, getWatchRoute, listPendingUploads, listUploads, resumeUpload, watchLink} from "./media.js";
import {Catalog, Home, Uploads} from "./pages.jsx";
import {Collections, saveWord} from "./collections.jsx";
import {useCollections} from "./collection-storage.js";
import {useCatalog, useSavedVideos} from "./catalog-storage.js";
import {AuthPage, useAccount} from "./auth.jsx";
import {Watch} from "./watch.jsx";
import {Profile, useProfile} from "./profile.jsx";
import {folderPath, MAX_UPLOAD_FOLDER_DEPTH, removeUploadFolder} from "./upload-folders.js";
import "./profile-collections.css";

const tabs = [["#home", "Home"], ["#/catalog", "Catalog"], ["#/uploads", "My uploads"], ["#/collections", "Collections"]];

function isPrivateRoute(hash) {
  return hash === "#/profile" || hash.startsWith("#/watch/");
}

function Dialog({content, onClose}) {
  const ref = useRef(null);
  useEffect(() => {
    if (content) {
      if (!ref.current.open) ref.current.showModal();
      if (ref.current.querySelector("input")) ref.current.querySelector("input").focus();
    } else if (ref.current.open) ref.current.close();
  }, [content]);
  return <dialog ref={ref} aria-labelledby="panel-title" onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <button type="button" id="close" aria-label="Close" onClick={onClose}>×</button>
    <h2 id="panel-title">{content?.title}</h2><div id="panel">{content?.body}</div>
  </dialog>;
}

function ConfirmVideoRemoval({title, message, onRemove, onClose}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function confirm() {
    setBusy(true);
    setError("");
    try {
      await onRemove();
      onClose();
    } catch (problem) {
      setError(problem.message || "Could not delete the video. Try again.");
      setBusy(false);
    }
  }

  return <div className="removal-confirmation">
    <p>{message}</p>
    {error && <p role="alert">{error}</p>}
    <div>
      <button type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" disabled={busy} onClick={confirm}>{busy ? "Deleting…" : title}</button>
    </div>
  </div>;
}

function Workspace({hash, mode, account, onSubmitAccount, onSignOut, onUpdateProfile}) {
  const [{uploads, folders: uploadFolders}, setUploadLibrary] = useState({uploads: [], folders: []});
  const canManage = Boolean(account);
  const profileOpen = hash === "#/profile";
  const {profile, update: updateProfile} = useProfile(account, onUpdateProfile);
  const {catalog, editable: catalogEditable, removeFilm} = useCatalog();
  const {savedFilms, isSaved, toggleFilm, bookmarkFailed} = useSavedVideos(catalog, uploads, canManage);
  const {collections, setCollections, failed, retry} = useCollections(account?.development === true, canManage);
  const [activeCollection, setActiveCollection] = useState("favorites");
  const [dialog, setDialog] = useState(null);
  const [uploadRequest, setUploadRequest] = useState(null);
  const [uploadTasks, setUploadTasks] = useState([]);
  const [catalogSearch, setCatalogSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeFolderId, setActiveFolderId] = useState(null);
  const [sectionWatch, setSectionWatch] = useState({"#/catalog": null, "#/uploads": null});
  const content = useRef(null);
  const searchField = useRef(null);
  const searchButton = useRef(null);
  const watch = getWatchRoute(hash, uploads, catalog);
  const active = tabs.find(([route]) => route === (watch?.back || hash)) || tabs[0];
  const guestSection = !canManage && !mode && (hash === "#/uploads" || hash === "#/collections");
  const homeOpen = !mode && !watch && !profileOpen && active[0] === "#home";

  useEffect(() => {
    let active = true;
    if (!canManage) {
      setUploadLibrary({uploads: [], folders: []});
      return () => { active = false; };
    }
    Promise.all([listUploads(), listPendingUploads()]).then(([uploads, pending]) => {
      if (!active) return;
      setUploadLibrary(current => ({...current, uploads}));
      const tasks = pending.map(item => ({
        ...item, totalBytes: item.total_bytes || 0, uploadedBytes: item.uploaded_bytes || 0,
        processingProgress: item.processing_progress ?? 0, processingStage: item.processing_stage || null,
        source: null, folderId: null, phase: item.status,
        status: item.status === "uploading" ? "paused" : item.status,
        needsFile: item.status === "uploading",
        error: item.status === "uploading" ? "Choose the same file to continue this interrupted upload." : item.error || ""
      }));
      setUploadTasks(tasks);
      for (const task of tasks.filter(item => item.status === "processing")) void runUploadTask(task);
    }).catch(() => {});
    return () => { active = false; };
  }, [canManage]);
  useEffect(() => { setDialog(null); }, [hash]);
  useEffect(() => {
    if (watch?.back && (watch.back === "#/catalog" || watch.back === "#/uploads")) {
      setSectionWatch(current => current[watch.back] === hash ? current : {...current, [watch.back]: hash});
    }
  }, [hash, watch?.back]);
  useEffect(() => {
    const pageTitle = mode ? (mode === "register" ? "Create an account" : "Sign in")
      : profileOpen ? "Profile" : watch?.film.title || active[1];
    document.title = homeOpen ? "RE:CUE — English through film" : pageTitle + " — RE:CUE";
    content.current.scrollTop = 0;
  }, [hash, active, watch?.film.title, mode, profileOpen, homeOpen]);

  useEffect(() => {
    if (searchOpen) searchField.current.focus();
  }, [searchOpen]);

  function requireRegistration(event) {
    if (!event.target.closest("button, a, summary")) return;
    event.preventDefault();
    event.stopPropagation();
    location.hash = "#/register";
  }

  async function addUpload(details, folderId = null) {
    if (!canManage) return;
    const upload = await createUpload(details);
    const item = {...upload, folderId};
    setUploadLibrary(library => ({
      ...library,
      uploads: [...library.uploads, {...item, folderId: library.folders.some(folder => folder.id === folderId) ? folderId : null}]
    }));
    return item;
  }

  function updateUploadTask(id, update) {
    setUploadTasks(tasks => tasks.map(task => task.id === id ? {...task, ...update} : task));
  }

  async function runUploadTask(task) {
    const controller = new AbortController();
    updateUploadTask(task.id, {
      controller,
      status: task.status === "processing" ? "processing" : "uploading",
      error: ""
    });
    try {
      const media = await resumeUpload(task.id, task.source, progress => updateUploadTask(task.id, {
        ...progress,
        status: progress.phase === "processing" ? "processing" : "uploading"
      }), controller.signal);
      const item = {...media, folderId: task.folderId};
      setUploadLibrary(library => ({
        ...library,
        uploads: [...library.uploads.filter(existing => existing.id !== item.id), item]
      }));
      setUploadTasks(tasks => tasks.filter(current => current.id !== task.id));
    } catch (error) {
      if (error.name === "AbortError") updateUploadTask(task.id, {status: "paused", controller: null});
      else updateUploadTask(task.id, {status: "failed", controller: null, error: error.message || "Не удалось загрузить видео."});
    }
  }

  async function startBackgroundUpload(details, folderId = null) {
    if (!canManage || typeof details.source === "string") return addUpload(details, folderId);
    const session = await createUploadSession(details);
    const task = {
      id: session.id, title: details.title, source: details.source, folderId,
      uploadedBytes: 0, totalBytes: details.source.size,
      processingProgress: 0, processingStage: null,
      status: "uploading", phase: "uploading", controller: null
    };
    setUploadTasks(current => [...current, task]);
    void runUploadTask(task);
  }

  function pauseUploadTask(task) {
    task.controller?.abort();
  }

  function resumeUploadTask(task) {
    void runUploadTask(task);
  }

  function chooseUploadSource(task, source) {
    if (source.size !== task.totalBytes || (task.original_filename && source.name.toLowerCase() !== task.original_filename.toLowerCase())) {
      updateUploadTask(task.id, {error: "Выберите тот же файл: имя и размер должны совпадать."});
      return;
    }
    updateUploadTask(task.id, {source, needsFile: false, error: ""});
  }

  async function cancelUploadTask(task) {
    task.controller?.abort();
    try {
      await deleteUpload(task.id);
      setUploadTasks(current => current.filter(item => item.id !== task.id));
    } catch (error) {
      updateUploadTask(task.id, {status: "failed", controller: null, error: error.message});
    }
  }

  function createFolder(details, parentId) {
    if (!canManage) return;
    const folder = {...details, id: crypto.randomUUID(), parentId};
    setUploadLibrary(library => {
      const parents = folderPath(library.folders, parentId);
      if ((parentId && !parents.length) || parents.length >= MAX_UPLOAD_FOLDER_DEPTH) return library;
      if (library.folders.some(item => item.parentId === parentId && item.name.toLowerCase() === folder.name.toLowerCase())) return library;
      return {...library, folders: [...library.folders, folder]};
    });
  }

  function deleteFolder(folder) {
    if (folderPath(uploadFolders, activeFolderId).some(item => item.id === folder.id)) {
      setActiveFolderId(folder.parentId);
    }
    setUploadLibrary(library => removeUploadFolder(library, folder));
  }

  function confirmVideoRemoval(title, message, onRemove) {
    const close = () => setDialog(current => current === confirmation ? null : current);
    const confirmation = {
      title,
      body: <ConfirmVideoRemoval title={title} message={message} onRemove={onRemove} onClose={close}/>
    };
    setDialog(confirmation);
  }

  function confirmUploadRemoval(film) {
    if (!canManage) return;
    const upload = uploads.find(item => item.id === film.id);
    if (!upload) return;
    confirmVideoRemoval("Delete video", "Delete “" + upload.title + "” from My uploads?", async () => {
      await deleteUpload(upload.id);
      if (isSaved(upload)) toggleFilm(upload);
      setUploadLibrary(library => ({...library, uploads: library.uploads.filter(item => item.id !== upload.id)}));
      for (const url of [upload.url, ...(upload.subtitles || []).map(track => track.url)]) {
        if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
      }
    });
  }

  function confirmCatalogRemoval(film) {
    if (account?.role !== "admin") return;
    confirmVideoRemoval("Delete from catalog", `Remove “${film.title}” from the catalog for everyone?`,
      () => removeFilm(film.image));
  }

  function leaveWatch(section) {
    setSectionWatch(current => ({...current, [section]: null}));
    location.hash = section;
  }

  function requestUpload(title) {
    setUploadRequest({title});
    location.hash = "#/uploads";
  }

  function closeSearch() {
    setSearchOpen(false);
    setCatalogSearch("");
    searchButton.current.focus();
  }

  function findFilms(event) {
    event.preventDefault();
    if (!searchOpen) return setSearchOpen(true);
    if (!catalogSearch.trim()) return closeSearch();
    location.hash = "#/catalog";
  }

  const activeUploadCount = uploadTasks.filter(task => task.status === "uploading" || task.status === "processing").length;

  return <div className="workspace">
    <header className={mode ? "account-header" : undefined}>
      <a className="brand" href="#home"><img src={asset("white-flower-transparent.png")} alt=""/>RE:CUE</a>
      <nav aria-label="Main navigation">{tabs.map(([route, label]) => {
        const isCurrent = !mode && !profileOpen && active[0] === route;
        const remembered = (route === "#/catalog" || route === "#/uploads") ? sectionWatch[route] : null;
        const targetHref = !isCurrent && remembered ? remembered : route;
        return <a key={route} href={targetHref} aria-current={isCurrent ? "page" : undefined} onClick={event => {
          if (isCurrent && watch && watch.back === route) {
            event.preventDefault();
            leaveWatch(route);
          }
        }}>
          {label}{route === "#/uploads" && activeUploadCount > 0 ? ` (${activeUploadCount})` : ""}
        </a>;
      })}</nav>
      <div className="tools">
        <form className="header-search" role="search" onSubmit={findFilms} onKeyDown={event => {
          if (event.key === "Escape" && searchOpen) {
            event.preventDefault();
            closeSearch();
          }
        }}>
          <input ref={searchField} id="header-search-input" type="search" aria-label="Search films by title or genre"
            placeholder="Search films" autoComplete="off" hidden={!searchOpen}
            value={catalogSearch} onChange={event => setCatalogSearch(event.target.value)}/>
          <button ref={searchButton} id="find" type="submit" aria-label="Search films"
            aria-expanded={searchOpen} aria-controls="header-search-input"><i className="lens" aria-hidden="true"/></button>
        </form>
        {!canManage
          ? <a className="guest-auth-link" href="#/login" aria-current={mode === "login" ? "page" : undefined}>Sign in</a>
          : <a className="profile-link" aria-label="Profile" href="#/profile" aria-current={profileOpen ? "page" : undefined}>
            <img src={asset("profile-circle.png")} alt=""/>
          </a>}
      </div>
    </header>
    <div id="page-content" className={mode ? "account-content" : undefined} role="region" aria-label="Page content" tabIndex={0} ref={content}
      onClickCapture={guestSection ? requireRegistration : undefined}>
      {failed && !mode && (watch || active[0] === "#/collections") && <p role="status">
        Could not sync collections. <button type="button" onClick={retry}>Retry</button>
      </p>}
      {bookmarkFailed && watch && <p role="status">Could not save the film. Try again.</p>}
      <Home catalog={catalog} hidden={!homeOpen} onUpload={canManage ? async details => {
        await startBackgroundUpload(details);
        location.hash = "#/uploads";
      } : undefined}/>
      <Catalog catalog={catalog} canWatch={canManage} onDelete={account?.role === "admin" && catalogEditable ? confirmCatalogRemoval : undefined}
        hidden={Boolean(mode || watch) || active[0] !== "#/catalog"} query={catalogSearch}/>
      {mode ? <AuthPage key={mode} mode={mode} onSubmit={onSubmitAccount}/>
        : profileOpen ? <Profile account={account} profile={profile} update={updateProfile} onSignOut={onSignOut}
        collections={collections} uploads={uploads}/>
        : watch ? <Watch key={hash} route={watch} collections={collections} saved={isSaved(watch.film)}
        onToggleFilm={() => toggleFilm(watch.film)} onAddVideo={requestUpload} onSelectCollection={setActiveCollection}
        onBack={leaveWatch}
        onSave={(film, sourceId, word) => setCollections(state => saveWord(state, film, sourceId, word))}
        onMoveWord={(id, groupId) => setCollections(state => ({
          ...state,
          words: state.words.map(word => word.id === id ? {...word, groupId} : word)
        }))}
        onRemove={id => setCollections(state => ({...state, words: state.words.filter(word => word.id !== id)}))}/>
        : active[0] === "#home" || active[0] === "#/catalog" ? null
        : active[0] === "#/uploads" ? <Uploads catalog={catalog} uploads={uploads} tasks={uploadTasks} request={uploadRequest} guest={!canManage}
          onRequestHandled={() => setUploadRequest(null)} onUpload={startBackgroundUpload} onPauseUpload={pauseUploadTask}
          onResumeUpload={resumeUploadTask} onChooseUpload={chooseUploadSource} onCancelUpload={cancelUploadTask} onRetryUpload={resumeUploadTask}
          onDeleteUpload={confirmUploadRemoval} folders={uploadFolders}
          activeFolderId={activeFolderId} onOpenFolder={setActiveFolderId} onDialog={setDialog}
          onCreateFolder={createFolder} onDeleteFolder={deleteFolder}/>
        : <Collections collections={collections} setCollections={setCollections} activeId={activeCollection}
          onSelect={setActiveCollection} savedFilms={savedFilms} uploads={uploads} catalog={catalog} onDialog={setDialog}/>}
    </div>
    <Dialog content={dialog} onClose={() => setDialog(null)}/>
  </div>;
}

function App() {
  const [hash, setHash] = useState(() => location.hash);
  const {account, submitAccount, signOut, updateAccount} = useAccount();
  useEffect(() => {
    const update = () => setHash(location.hash);
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  const needsSignIn = account === null && isPrivateRoute(hash);
  useEffect(() => {
    if (!needsSignIn || location.hash !== hash) return;
    history.replaceState(history.state, "", "#/login");
    setHash("#/login");
  }, [needsSignIn, hash]);

  const route = needsSignIn ? "#/login" : hash;
  const mode = route === "#/register" ? "register" : route === "#/login" ? "login" : null;
  if (account === undefined && !mode) return null;
  return <Workspace key={account?.id ?? "guest"} hash={route} mode={mode} account={account}
    onSubmitAccount={submitAccount} onSignOut={signOut} onUpdateProfile={updateAccount}/>;
}

createRoot(document.getElementById("root")).render(<App/>);
