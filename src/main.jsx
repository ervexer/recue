import {t, setLanguage} from "./i18n.js";
import React, {useEffect, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {asset, createUpload, createUploadSession, deleteUpload, getWatchRoute, listLibrary, savePlacement, saveFolder, deleteFolderById, resumeUpload, watchLink} from "./media.js";
import {Catalog, Home, Uploads, MoveVideo} from "./pages.jsx";
import {Collections, saveWord} from "./collections.jsx";
import {useCollections} from "./collection-storage.js";
import {useCatalog, useSavedVideos} from "./catalog-storage.js";
import {AuthPage, useAccount} from "./auth.jsx";
import {Profile, useProfile} from "./profile.jsx";
import {folderPath, removeUploadFolder} from "./upload-folders.js";
import {Playback, usePlayback} from "./playback.js";
import "@fontsource-variable/alumni-sans-sc";
import "./profile-collections.css";
import "./interface.css";
import "./practice.css";
import "./folders.css";
import {LibrarySearch} from "./LibrarySearch.jsx";
import "./navigation.css";
import "./mobile.css";

const Watch = React.lazy(() => import("./watch.jsx").then(module => ({default: module.Watch})));

function Status({message, retry}) {
  return <p className="service-status" role="status">{t(message)}
    {retry && <button type="button" onClick={retry}>{t("Retry")}</button>}
  </p>;
}

class PageBoundary extends React.Component {
  state = {failed: false};
  static getDerivedStateFromError() { return {failed: true}; }
  render() {
    if (this.state.failed) return <Status message="Could not open the page." retry={() => location.reload()}/>;
    return this.props.children;
  }
}

const tabs = [["#home", "Home"], ["#/catalog", "Catalog"], ["#/uploads", "My uploads"], ["#/collections", "Collections"]];
const tabIcons = {
  Home: "M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z",
  Catalog: "M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z",
  "My uploads": "M12 16V3m-5 5 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4",
  Collections: "M5 3h14v18l-7-5-7 5Z"
};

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
    <button type="button" id="close" aria-label={t("Close")} onClick={onClose}>×</button>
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
      setError(t(problem.message) || t("Could not delete the video. Try again."));
      setBusy(false);
    }
  }

  return <div className="removal-confirmation">
    <p>{message}</p>
    {error && <p role="alert">{error}</p>}
    <div>
      <button type="button" disabled={busy} onClick={onClose}>{t("Cancel")}</button>
      <button type="button" disabled={busy} onClick={confirm}>{busy ? t("Deleting…") : title}</button>
    </div>
  </div>;
}

function Workspace({preferences, change, hash, mode, account, onSubmitAccount, onSignOut, onUpdateProfile}) {
  const [{uploads, folders: uploadFolders, series, local}, setUploadLibrary] = useState({uploads: [], folders: [], series: []});
  const canManage = Boolean(account);
  const [profileOpen, setProfileOpen] = useState(hash === "#/profile");
  const {profile, update: updateProfile} = useProfile(account, onUpdateProfile);
  const playback = usePlayback(account);
  const {catalog: publicCatalog, editable: catalogEditable, status: catalogStatus, retryCatalog, refresh, removeFilm} = useCatalog(preferences.language);
  const catalog = React.useMemo(() => {
    const preferences = new Map(series.map(item => [item.id, item]));
    const examples = publicCatalog.examples.filter(item => !preferences.get(item.id)?.hidden)
      .map(item => ({...item, folderId: preferences.get(item.id)?.folderId ?? null}));
    return {...publicCatalog, examples};
  }, [publicCatalog, series]);
  const {savedFilms, isSaved, toggleFilm, bookmarkFailed} = useSavedVideos(catalog, uploads, canManage);
  const {collections, setCollections, failed, retry} = useCollections(account?.development === true, canManage);
  const [activeCollection, setActiveCollection] = useState("favorites");
  const [dialog, setDialog] = useState(null);
  const [uploadRequest, setUploadRequest] = useState(null);
  const [uploadTasks, setUploadTasks] = useState([]);
  const [libraryStatus, setLibraryStatus] = useState(canManage ? "loading" : "ready");
  const [libraryAttempt, setLibraryAttempt] = useState(0);
  const transfers = useRef(new Map());
  const movedFolders = useRef(new Map());
  const [catalogSearch, setCatalogSearch] = useState("");
  const [activeFolderId, setActiveFolderId] = useState(null);
  const [sectionWatch, setSectionWatch] = useState({"#/catalog": null, "#/uploads": null});
  const content = useRef(null);
  const watchRequested = hash.startsWith("#/watch/");
  const watch = watchRequested && (hash.startsWith("#/watch/uploads/") || catalogStatus !== "loading")
    ? getWatchRoute(hash, uploads, catalog) : null;
  const watchLoading = libraryStatus === "loading" || catalogStatus === "loading";
  const active = tabs.find(([route]) => route === (watch?.back || hash)) || tabs[0];
  const guestSection = !canManage && !mode && (hash === "#/uploads" || hash === "#/collections");
  const homeOpen = !mode && !watchRequested && active[0] === "#home";

  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    setLibraryStatus("loading");
    listLibrary(AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]), account.development).then(({pending, ...library}) => {
      if (controller.signal.aborted) return;
      setUploadLibrary(library);
      const tasks = pending.map(item => ({
        ...item, totalBytes: item.total_bytes || 0, uploadedBytes: item.uploaded_bytes || 0,
        processingProgress: item.processing_progress ?? 0, processingStage: item.processing_stage || null,
        source: null, folderId: item.folderId ?? null, phase: item.status,
        status: item.status === "uploading" ? "paused" : item.status,
        needsFile: item.status === "uploading",
        error: item.status === "uploading" ? t("Choose the same file to continue this interrupted upload.") : item.error || ""
      }));
      setUploadTasks(tasks);
      setLibraryStatus("ready");
      for (const task of tasks.filter(item => item.status === "processing")) void runUploadTask(task);
    }).catch(() => { if (!controller.signal.aborted) setLibraryStatus("failed"); });
    return () => controller.abort();
  }, [canManage, libraryAttempt]);
  useEffect(() => () => {
    for (const controller of transfers.current.values()) controller.abort();
    transfers.current.clear();
  }, []);
  useEffect(() => { setDialog(null); }, [hash]);
  useEffect(() => {
    if (watch?.back && (watch.back === "#/catalog" || watch.back === "#/uploads")) {
      setSectionWatch(current => current[watch.back] === hash ? current : {...current, [watch.back]: hash});
    }
  }, [hash, watch?.back]);
  useEffect(() => {
    const pageTitle = mode ? (mode === "register" ? t("Create an account") : t("Sign in"))
      : watch?.film.title || active[1];
    document.title = homeOpen ? "RE:CUE — English through film" : t(pageTitle) + " — RE:CUE";
    content.current.scrollTop = 0;
  }, [hash, active, watch?.film.title, mode, homeOpen, preferences.language]);

  useEffect(() => {
    setProfileOpen(hash === "#/profile");
  }, [hash]);

  function requireRegistration(event) {
    if (!event.target.closest("button, a, summary")) return;
    event.preventDefault();
    event.stopPropagation();
    location.hash = "#/register";
  }

  async function addUpload(details, folderId = null) {
    if (!canManage) return;
    const upload = await createUpload({...details, folderId});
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
    if (transfers.current.has(task.id) || task.needsFile) return;
    const controller = new AbortController();
    transfers.current.set(task.id, controller);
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
      if (controller.signal.aborted) return;
      let folderId = task.folderId;
      while (movedFolders.current.has(folderId)) folderId = movedFolders.current.get(folderId);
      const item = {...media, folderId};
      setUploadLibrary(library => ({
        ...library,
        uploads: [...library.uploads.filter(existing => existing.id !== item.id), item]
      }));
      setUploadTasks(tasks => tasks.filter(current => current.id !== task.id));
    } catch (error) {
      if (error.name === "AbortError") updateUploadTask(task.id, {status: "paused", controller: null});
      else updateUploadTask(task.id, {status: "failed", controller: null, error: error.message || "Не удалось загрузить видео."});
    } finally {
      transfers.current.delete(task.id);
    }
  }

  async function startBackgroundUpload(details, folderId = null) {
    if (!canManage || typeof details.source === "string") return addUpload(details, folderId);
    const session = await createUploadSession({...details, folderId});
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

  async function createFolder(details, parentId) {
    if (!canManage) return;
    const {id} = await saveFolder({...details, parentId});
    const folder = {...details, id, parentId};
    setUploadLibrary(library => ({...library, folders: [...library.folders, folder]}));
    return folder;
  }

  function deleteFolder(folder) {
    confirmVideoRemoval(t("Delete folder"), t("Delete “") + folder.name +
      t("” and its subfolders? Any videos inside will move to the parent folder."), async () => {
      const removed = uploadFolders.filter(item => folderPath(uploadFolders, item.id).some(parent => parent.id === folder.id));
      await deleteFolderById(folder.id, folder.parentId, new Set(removed.map(item => item.id)), local);
      for (const item of removed) movedFolders.current.set(item.id, folder.parentId);
      if (movedFolders.current.has(activeFolderId)) setActiveFolderId(folder.parentId);
      setUploadLibrary(library => removeUploadFolder(library, folder));
      setUploadTasks(tasks => tasks.map(task => movedFolders.current.has(task.folderId)
        ? {...task, folderId: folder.parentId} : task));
    });
  }

  function confirmVideoRemoval(title, message, onRemove) {
    const close = () => setDialog(current => current === confirmation ? null : current);
    const confirmation = {
      title,
      body: <ConfirmVideoRemoval title={title} message={message} onRemove={onRemove} onClose={close}/>
    };
    setDialog(confirmation);
  }

  async function placeVideo(film, folderId, hidden = false) {
    const shared = film.type === "series" || Boolean(film.seasons);
    await savePlacement(shared ? "series" : "upload", film.id, folderId, hidden, local);
    setUploadLibrary(library => shared ? {
      ...library, series: [...library.series.filter(item => item.id !== film.id), {id: film.id, folderId, hidden}]
    } : {
      ...library, uploads: library.uploads.map(item => item.id === film.id ? {...item, folderId} : item)
    });
  }

  function moveVideo(film) {
    const close = () => setDialog(current => current === dialogContent ? null : current);
    const dialogContent = {
      title: t("Move to folder"),
      body: <MoveVideo film={film} folders={uploadFolders} onCreate={createFolder} onCancel={close}
        onMove={async id => { await placeVideo(film, id); close(); }}/>
    };
    setDialog(dialogContent);
  }

  function confirmUploadRemoval(film) {
    if (!canManage) return;
    const upload = uploads.find(item => item.id === film.id);
    if (!upload) {
      confirmVideoRemoval(t("Remove from My uploads"), t("Remove “") + film.title +
        t("” from your uploads? Other users will still see it."), async () => {
        await placeVideo(film, null, true);
        setSectionWatch(current => current["#/uploads"] === watchLink(film) ? {...current, "#/uploads": null} : current);
      });
      return;
    }
    confirmVideoRemoval(t("Delete video"), t("Delete “") + upload.title + t("” from My uploads?"), async () => {
      await deleteUpload(upload.id);
      // PostgreSQL cascades bookmark and playback deletion.
      setSectionWatch(current => current["#/uploads"] === watchLink(upload) ? {...current, "#/uploads": null} : current);
      setUploadLibrary(library => ({...library, uploads: library.uploads.filter(item => item.id !== upload.id)}));
      for (const url of [upload.url, ...(upload.subtitles || []).map(track => track.url)]) {
        if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
      }
    });
  }

  function confirmCatalogRemoval(film) {
    if (account?.role !== "admin") return;
    confirmVideoRemoval(t("Delete from catalog"), t("Remove “") + film.title + t("” from the catalog for everyone?"),
      async () => {
        await removeFilm(film.image);
        setSectionWatch(current => current["#/catalog"] === watchLink(film) ? {...current, "#/catalog": null} : current);
      });
  }

  function leaveWatch(section) {
    setSectionWatch(current => ({...current, [section]: null}));
    location.hash = section;
  }

  function requestUpload(title) {
    setUploadRequest({title});
    location.hash = "#/uploads";
  }

  function closeProfile() {
    setProfileOpen(false);
    if (location.hash === "#/profile") location.hash = "#home";
  }

  function openSearchFolder(folderId) {
    setActiveFolderId(folderId ?? null);
    content.current.scrollTop = 0;
    leaveWatch("#/uploads");
  }

  const activeUploadCount = uploadTasks.filter(task => task.status === "uploading" || task.status === "processing").length;

  return <Playback.Provider value={playback}><div className="workspace">
    <header className={mode ? "account-header" : undefined}>
      <a className="brand" href="#home"><img src={asset("white-flower-transparent.png")} alt=""/>RE:CUE</a>
      <nav aria-label={t("Main navigation")}>{tabs.map(([route, label]) => {
        const isCurrent = !mode && active[0] === route;
        const remembered = (route === "#/catalog" || route === "#/uploads") ? sectionWatch[route] : null;
        const targetHref = !isCurrent && remembered ? remembered : route;
        return <a key={route} href={targetHref} aria-current={isCurrent ? "page" : undefined} onClick={event => {
          if (isCurrent && watch && watch.back === route) {
            event.preventDefault();
            leaveWatch(route);
          }
        }}>
          <svg className="tab-icon" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={tabIcons[label]}/></svg>
          <span>{t(label)}{route === "#/uploads" && activeUploadCount > 0 ? ` (${activeUploadCount})` : ""}</span>
        </a>;
      })}</nav>
      <div className="tools">
        <LibrarySearch catalog={catalog} uploads={canManage ? uploads : null} folders={uploadFolders}
          tasks={uploadTasks} onFolder={openSearchFolder} query={catalogSearch} onQuery={setCatalogSearch}
          loading={catalogStatus === "loading" || libraryStatus === "loading"}/>
        {!canManage
          ? <a className="guest-auth-link" href="#/login" aria-current={mode === "login" ? "page" : undefined}>{t("Sign in")}</a>
          : <button type="button" className="profile-link" aria-label={t("Profile")} aria-haspopup="dialog"
              aria-expanded={profileOpen} onClick={() => setProfileOpen(true)}>
            <img src={asset("profile-circle.png")} alt=""/>
          </button>}
      </div>
    </header>
    <div id="page-content" className={mode ? "account-content" : undefined} role="region" aria-label={t("Page content")} tabIndex={0} ref={content}
      onClickCapture={guestSection ? requireRegistration : undefined}>
      {catalogStatus === "failed" && !mode && <Status message="Catalog unavailable. Showing bundled titles." retry={retryCatalog}/>}
      {libraryStatus === "failed" && <Status message="Could not load uploads." retry={() => setLibraryAttempt(n => n + 1)}/>}
      {failed && !mode && (watch || active[0] === "#/collections") && <p role="status">
        {t("Could not sync collections.")} <button type="button" onClick={retry}>{t("Retry")}</button>
      </p>}
      {bookmarkFailed && watch && <p role="status">{t("Could not save the film. Try again.")}</p>}
      {playback.failed && <p role="status">{t("Playback saved on this device. Database sync unavailable.")}</p>}
      <Home uploads={uploads} preferred={profile.englishLevel} catalog={catalog} hidden={!homeOpen} onUpload={canManage && libraryStatus === "ready" ? async details => {
        await startBackgroundUpload(details);
        location.hash = "#/uploads";
      } : undefined}/>
      <Catalog catalog={catalog} canWatch={canManage} onDelete={account?.role === "admin" && catalogEditable ? confirmCatalogRemoval : undefined}
        hidden={Boolean(mode || watch) || active[0] !== "#/catalog"} query={catalogSearch}/>
      {mode ? <AuthPage key={mode} mode={mode} onSubmit={onSubmitAccount}/>
        : watchRequested && !watch ? <Status message={watchLoading ? "Loading…" : "Video unavailable."}/>
        : watch ? <React.Suspense fallback={<Status message="Loading…"/>}><Watch preferences={preferences} change={change} profile={profile} key={hash} route={watch} collections={collections} saved={isSaved(watch.film)}
        onToggleFilm={() => toggleFilm(watch.film)} onAddVideo={requestUpload} onSelectCollection={setActiveCollection}
        onBack={leaveWatch}
        onSave={(film, sourceId, word) => setCollections(state => saveWord(state, film, sourceId, word))}
        onEnrich={(id, data, pendingCaption) => setCollections(state => ({...state, words: state.words.map(word =>
          word.id === id ? {...word, transcription: word.transcription || data.transcription || "", examples: word.examples || data.example || "",
            translationTerm: word.translationTerm || data.translation?.slice(0, 160) || "",
            translation: !word.translation || word.translation === pendingCaption
              ? data.context_translation || word.translation || "" : word.translation} : word)}))}
        onMoveWord={(id, groupId) => setCollections(state => ({
          ...state,
          words: state.words.map(word => word.id === id ? {...word, groupId} : word)
        }))}
        onRemove={id => setCollections(state => ({...state, words: state.words.filter(word => word.id !== id)}))}/></React.Suspense>
        : active[0] === "#home" || active[0] === "#/catalog" ? null
        : active[0] === "#/uploads" && libraryStatus !== "ready" ? (libraryStatus === "loading" && <Status message="Loading…"/>)
        : active[0] === "#/uploads" ? <Uploads catalog={catalog} uploads={uploads} tasks={uploadTasks} request={uploadRequest} guest={!canManage}
          onRequestHandled={() => setUploadRequest(null)} onUpload={startBackgroundUpload} onPauseUpload={pauseUploadTask}
          onResumeUpload={resumeUploadTask} onChooseUpload={chooseUploadSource} onCancelUpload={cancelUploadTask} onRetryUpload={resumeUploadTask}
          onDeleteUpload={confirmUploadRemoval} onMoveUpload={moveVideo} folders={uploadFolders}
          activeFolderId={activeFolderId} onOpenFolder={setActiveFolderId}
          onCreateFolder={createFolder} onDeleteFolder={deleteFolder}/>
        : <Collections collections={collections} setCollections={setCollections} activeId={activeCollection}
          onSelect={setActiveCollection} savedFilms={savedFilms} uploads={uploads} catalog={catalog} onDialog={setDialog}/>}
    </div>
    {profileOpen && canManage && <Profile onClose={closeProfile} preferences={preferences} change={change} account={account} profile={profile} update={updateProfile} onSignOut={onSignOut}
        collections={collections} uploads={uploads} catalog={catalog} refresh={refresh} editable={catalogEditable} onDelete={confirmCatalogRemoval}/>}
    <Dialog content={dialog} onClose={() => setDialog(null)}/>
  </div></Playback.Provider>;
}

function App() {
  const [preferences, setPreferences] = useState(() => {
    const defaults = {theme: "dark", language: "en", size: 100, background: "dark", pauseOnWordClick: true, autoAnalyze: false};
    let next = defaults;
    try { next = {...defaults, ...JSON.parse(localStorage.getItem("recue-caption-style-v1"))}; } catch {}
    setLanguage(next.language);
    return next;
  });
  function change(changes) {
    const next = {...preferences, ...changes};
    setLanguage(next.language);
    setPreferences(next);
    try { localStorage.setItem("recue-caption-style-v1", JSON.stringify(next)); } catch {}
  }

  React.useLayoutEffect(() => {
    const scheme = matchMedia("(prefers-color-scheme: light)");
    const apply = () => {
      document.documentElement.lang = preferences.language;
      document.documentElement.dataset.theme = preferences.theme === "system"
        ? (scheme.matches ? "light" : "dark") : preferences.theme;
    };
    apply();
    scheme.addEventListener("change", apply);
    return () => scheme.removeEventListener("change", apply);
  }, [preferences]);
  const [hash, setHash] = useState(() => location.hash);
  const {account, submitAccount, signOut, updateAccount, sessionFailed, retrySession} = useAccount();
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
  if (account === undefined && !mode) return sessionFailed
    ? <Status message="Account service unavailable." retry={retrySession}/>
    : <Status message="Loading…"/>;
  return <Workspace preferences={preferences} change={change} key={account?.id ?? "guest"} hash={route} mode={mode} account={account}
    onSubmitAccount={submitAccount} onSignOut={signOut} onUpdateProfile={updateAccount}/>;
}

createRoot(document.getElementById("root")).render(<PageBoundary><App/></PageBoundary>);
