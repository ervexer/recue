import React, {useEffect, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {asset, createUpload, getWatchRoute, watchLink} from "./media.js";
import {Catalog, Home, Uploads} from "./pages.jsx";
import {Collections, saveWord} from "./collections.jsx";
import {useCollections} from "./collection-storage.js";
import {Watch} from "./watch.jsx";

const tabs = [["#home", "Home"], ["#/catalog", "Catalog"], ["#/uploads", "My uploads"], ["#/collections", "Collections"]];

function Dialog({content, onClose}) {
  const ref = useRef(null);
  useEffect(() => {
    if (content) {
      if (!ref.current.open) ref.current.showModal();
      if (ref.current.querySelector("input")) ref.current.querySelector("input").focus();
    } else if (ref.current.open) ref.current.close();
  }, [content]);
  return <dialog ref={ref} aria-labelledby="panel-title" onClose={onClose}>
    <button type="button" id="close" aria-label="Close" onClick={onClose}>×</button>
    <h2 id="panel-title">{content?.title}</h2><div id="panel">{content?.body}</div>
  </dialog>;
}

function App() {
  const [hash, setHash] = useState(() => location.hash);
  const [uploads, setUploads] = useState([]);
  const [savedFilms, setSavedFilms] = useState([]);
  const {collections, setCollections, failed, retry} = useCollections();
  const [activeCollection, setActiveCollection] = useState("favorites");
  const [dialog, setDialog] = useState(null);
  const [uploadRequest, setUploadRequest] = useState(null);
  const [catalogSearchVisible, showCatalogSearch] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const content = useRef(null);
  const homeSearch = useRef(null);
  const nextUpload = useRef(0);
  const watch = getWatchRoute(hash, uploads);
  const active = tabs.find(([route]) => route === (watch?.back || hash)) || tabs[0];

  useEffect(() => {
    const update = () => { setHash(location.hash); setDialog(null); };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => {
    document.title = watch?.film.title ? watch.film.title + " — RE:CUE"
      : active[0] === "#home" ? "RE:CUE — English through film" : active[1] + " — RE:CUE";
    content.current.scrollTop = 0;
  }, [hash, active, watch?.film.title]);

  async function addUpload(details) {
    const upload = await createUpload(details);
    const item = {...upload, id: nextUpload.current++};
    setUploads(current => [...current, item]);
    return item;
  }

  function toggleFilm(film) {
    setSavedFilms(current => current.includes(film) ? current.filter(item => item !== film) : [...current, film]);
  }

  function requestUpload(title) {
    setUploadRequest({title});
    location.hash = "#/uploads";
  }

  function findFilms() {
    if (!watch && active[0] === "#home") return homeSearch.current?.focus();
    showCatalogSearch(true);
    setSearchRequest(number => number + 1);
    location.hash = "#/catalog";
  }

  return <>
    <header>
      <a className="brand" href="#home"><img src={asset("white-flower-transparent.png")} alt=""/>RE:CUE</a>
      <nav aria-label="Main navigation">{tabs.map(([route, label]) =>
        <a key={route} href={route} aria-current={active[0] === route ? "page" : undefined}>{label}</a>)}</nav>
      <div className="tools">
        <button id="find" aria-label="Search films" onClick={findFilms}><i className="lens"/></button>
        <button aria-label="Profile" onClick={() => setDialog({
          title: "Profile", body: <><p>Local viewing session</p><div className="profile-links"><a href="#/uploads" onClick={() => setDialog(null)}>My uploads</a><a href="#/collections" onClick={() => setDialog(null)}>Collections</a></div></>
        })}><img src={asset("profile-circle.png")} alt=""/></button>
      </div>
    </header>
    <div id="page-content" role="region" aria-label="Page content" tabIndex={0} ref={content}>
      {failed && (watch || active[0] === "#/collections") && <p role="status">
        Could not sync collections. <button type="button" onClick={retry}>Retry</button>
      </p>}
      <Home hidden={Boolean(watch) || active[0] !== "#home"} searchRef={homeSearch} onUpload={async details => {
        const item = await addUpload(details);
        location.hash = watchLink(item);
      }}/>
      <Catalog hidden={Boolean(watch) || active[0] !== "#/catalog"} showSearch={catalogSearchVisible} searchRequest={searchRequest}/>
      {watch ? <Watch key={hash} route={watch} collections={collections} saved={savedFilms.includes(watch.film)}
        onToggleFilm={() => toggleFilm(watch.film)} onAddVideo={requestUpload} onSelectCollection={setActiveCollection}
        onSave={(film, sourceId, word) => setCollections(state => saveWord(state, film, sourceId, word))}
        onRemove={id => setCollections(state => ({...state, words: state.words.filter(word => word.id !== id)}))}/>
        : active[0] === "#home" || active[0] === "#/catalog" ? null
        : active[0] === "#/uploads" ? <Uploads uploads={uploads} request={uploadRequest} onRequestHandled={() => setUploadRequest(null)} onUpload={addUpload}/>
        : <Collections collections={collections} setCollections={setCollections} activeId={activeCollection}
          onSelect={setActiveCollection} savedFilms={savedFilms} onDialog={setDialog}/>}
    </div>
    <Dialog content={dialog} onClose={() => setDialog(null)}/>
  </>;
}

createRoot(document.getElementById("root")).render(<App/>);
