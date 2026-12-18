import {t} from "./i18n.js";
import React, {useEffect, useRef, useState} from "react";
import {asset, formatTime, watchLink} from "./media.js";
import {Filter} from "./pages.jsx";
import {favorites} from "./collection-state.js";

export function saveWord(state, film, sourceId, details) {
  if (state.words.some(note => note.sourceId === sourceId && note.time === details.time &&
    note.word.toLowerCase() === details.word.toLowerCase())) return state;
  const name = (film.originalTitle || film.title).trim();
  const source = name.toLowerCase();
  const known = state.groups.find(item => item.source === source) ||
    state.groups.find(item => item.name.toLowerCase() === source);
  const group = known || {id: "film-" + details.id, name, source};
  return {
    groups: known ? state.groups : [...state.groups, group],
    words: [...state.words, {...details, sourceId, title: name, groupId: group.id}]
  };
}

function findVideoForWord(word, uploads = [], catalog = {films: [], examples: []}) {
  if (word.sourceId.startsWith("manual:")) return null;
  if (word.sourceId.startsWith("catalog:")) {
    return catalog.films.find(item => item.image === word.sourceId.slice(8)) || null;
  }
  const bySource = uploads.find(item => item.wordSourceId && item.wordSourceId === word.sourceId);
  if (bySource) return bySource;
  const titleLower = (word.title || "").trim().toLowerCase();
  if (!titleLower) return null;
  return uploads.find(item => item.title?.toLowerCase() === titleLower)
    || catalog.films?.find(item => item.title?.toLowerCase() === titleLower)
    || catalog.examples?.find(item => item.title?.toLowerCase() === titleLower)
    || null;
}

function progressIdFor(film) {
  return film.slug || film.id || film.image || film.wordSourceId || ("title:" + film.title.toLowerCase());
}

function downloadCsv(name, words) {
  const escape = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const rows = [
    ["Word", "Translation", "Context", "Russian Context", "Source", "Time"].map(escape).join(","),
    ...words.map(word => [
      word.word,
      word.translationTerm || "",
      word.context || "",
      word.translation || "",
      word.title || "",
      formatTime(word.time || 0)
    ].map(escape).join(","))
  ];
  const blob = new Blob(["\uFEFF" + rows.join("\r\n")], {type: "text/csv;charset=utf-8"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = (name.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60) || "collection") + ".csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function closeMenus(root, except = null) {
  for (const menu of root.querySelectorAll(".collection-menu[open]")) {
    if (!menu.contains(except) && !except?.contains(menu)) menu.open = false;
  }
}

function Menu({label, children, nested = false}) {
  return <details className={"collection-menu" + (nested ? " collection-submenu" : "")} onToggle={event => {
    const menu = event.currentTarget;
    if (menu.open && !nested) closeMenus(menu.closest("#collections-page"), menu);
    if (!menu.open) {
      const child = menu.querySelector(".collection-submenu");
      if (child) child.open = false;
    }
  }} onKeyDown={event => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary").focus();
  }}>
    <summary aria-label={label}>{nested ? label : "•••"}</summary>
    <div className="options">{children}</div>
  </details>;
}

function MenuAction({run, danger = false, disabled = false, children}) {
  return <button type="button" className={danger ? "is-destructive" : undefined} disabled={disabled} onClick={event => {
    const menu = event.currentTarget.closest(".collection-menu:not(.collection-submenu)");
    closeMenus(menu.closest("#collections-page"));
    menu.querySelector("summary").focus();
    run();
  }}>{children}</button>;
}

function EditName({group, groups, onSubmit}) {
  const input = useRef(null);
  return <form className="collection-dialog-form" onSubmit={event => {
    event.preventDefault();
    const name = input.current.value.trim();
    if (!name || groups.some(item => item.id !== group?.id && item.name.toLowerCase() === name.toLowerCase())) {
      input.current.setCustomValidity(name ? t("A collection with this name already exists.") : t("Enter a collection name."));
      input.current.reportValidity();
      return;
    }
    onSubmit(name);
  }}>
    <input ref={input} required maxLength={80} defaultValue={group?.name || ""} aria-label={t("Collection name")}
      placeholder={t("Collection name")} onInput={() => input.current.setCustomValidity("")}/>
    <button type="submit">{group ? t("Save name") : t("Create collection")}</button>
  </form>;
}

function WordEditor({existing, onSubmit}) {
  return <form className="collection-word-form" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const word = String(form.get("word") || "").trim();
    const transcription = String(form.get("transcription") || "").trim();
    const translationTerm = String(form.get("translationTerm") || "").trim();
    const context = String(form.get("context") || "").trim();
    const translation = String(form.get("translation") || "").trim();
    if (!word) {
      const field = event.currentTarget.elements.word;
      field.setCustomValidity(t("Enter a word or phrase."));
      field.reportValidity();
      return;
    }
    const changed = existing && existing.word.toLowerCase() !== word.toLowerCase();
    onSubmit({word: word.toLowerCase(), translationTerm: translationTerm.toLowerCase(), context, translation,
      transcription: changed && transcription === existing.transcription ? "" : transcription,
      ...(changed ? {examples: ""} : {})});
  }}>
    <label>{t("Word or phrase")}
      <input name="word" required maxLength={160} defaultValue={existing?.word || ""} placeholder={t("e.g. blindfold")}
        onInput={event => event.currentTarget.setCustomValidity("")}/>
    </label>
    <label><span>{t("Transcription")} <small>{t("(optional)")}</small></span>
      <input className="ipa" name="transcription" maxLength={300} defaultValue={existing?.transcription || ""}
        placeholder="[ˈblaɪndfəʊld]" spellCheck={false}/>
    </label>
    <label>{t("Translation")}
      <input name="translationTerm" maxLength={160} defaultValue={existing?.translationTerm || ""} placeholder={t("e.g. повязка на глаза")}/>
    </label>
    <label><span>{t("Context sentence")} <small>{t("(optional)")}</small></span>
      <textarea name="context" rows={2} maxLength={500} defaultValue={existing?.context || ""} placeholder={t("Original sentence or dialogue line")}/>
    </label>
    <label><span>{t("Context translation")} <small>{t("(optional)")}</small></span>
      <textarea name="translation" rows={2} maxLength={500} defaultValue={existing?.translation || ""} placeholder={t("Translation of the full line")}/>
    </label>
    <button type="submit">{existing ? t("Save changes") : t("Add word")}</button>
  </form>;
}

function ShareText({value}) {
  const text = useRef(null);
  const [copied, setCopied] = useState(false);
  return <>
    <textarea ref={text} rows={7} readOnly aria-label={t("Collection text")} value={value}/>
    <button type="button" onClick={async () => {
      text.current.select();
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
      } catch {
        setCopied(document.execCommand("copy"));
      }
    }}>{copied ? t("Copied") : t("Copy collection")}</button>
  </>;
}

export function ContextText({text, term}) {
  if (!term || !text) return text;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const pattern = new RegExp("(?<![\\p{L}\\p{N}])(" + escaped + ")(?![\\p{L}\\p{N}])", "giu");
  return text.split(pattern).map((part, i) => i % 2
    ? <mark key={i} className="word-highlight">{part}</mark> : part);
}

function FlashcardPractice({words, groupName, onClose}) {
  const [queue, setQueue] = useState(() => words.map(item => item.id));
  const [known, setKnown] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const total = words.length;
  const current = words.find(item => item.id === queue[0]);

  function shuffle() {
    setQueue(currentQueue => {
      const copy = [...currentQueue];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    });
    setRevealed(false);
  }

  function markKnown() {
    setKnown(value => value + 1);
    setQueue(currentQueue => currentQueue.slice(1));
    setRevealed(false);
  }

  function markAgain() {
    setQueue(currentQueue => currentQueue.length > 1 ? [...currentQueue.slice(1), currentQueue[0]] : currentQueue);
    setRevealed(false);
  }

  function restart() {
    setQueue(words.map(item => item.id));
    setKnown(0);
    setRevealed(false);
  }

  const face = useRef(null);
  const complete = !current;
  useEffect(() => {
    face.current?.focus({preventScroll: true});
  }, [current?.id, revealed]);

  return <section className="collection-practice" aria-label={t("Practice") + " " + groupName}>
    <div className="collection-practice-bar">
      <span aria-live="polite">{t("Learned:")} <strong>{known} / {total}</strong></span>
      {queue.length > 1 && <button type="button" onClick={shuffle}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 5h3c5 0 7 14 12 14h3m-4-4 4 4-4 4M3 19h3q2 0 4-4m4-6q2-4 4-4h3m-4-4 4 4-4 4"/></svg>
        {t("Shuffle")}
      </button>}
      <button type="button" onClick={onClose}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 5 14 14M5 19 19 5"/></svg>
        {t("Exit practice")}
      </button>
    </div>
    <progress value={known} max={total} aria-label={t("Learned:")}/>
    <div className={"collection-flashcard" + (revealed ? " is-revealed" : "")}>
      {complete ? <div className="collection-practice-done" role="status">
        <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="m7 12 3 3 7-7"/></svg>
        <h2>{t("Session complete")}</h2>
        <p>{groupName} · {known} / {total}</p>
      </div> : <button ref={face} type="button" className="collection-flashcard-face"
        aria-expanded={revealed} onClick={() => setRevealed(value => !value)}>
        <span className="flashcard-label">
          <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="8" width="15" height="12" rx="2"/><path d="M7 4h12q3 0 3 3v8"/></svg>
          {revealed ? t("Answer") : t("Flashcards")}
        </span>
        <span className="flashcard-copy" key={current.id} aria-live="polite">
          <strong lang="en" className="collection-flashcard-word">{current.word}</strong>
          {current.transcription && <span className="flashcard-ipa">{current.transcription}</span>}
          {revealed && current.translationTerm && <strong lang="ru" className="collection-flashcard-term">{current.translationTerm}</strong>}
          {current.context && current.context !== current.word && <span lang="en" className="collection-flashcard-context">
            <ContextText text={current.context} term={current.word}/>
          </span>}
          {revealed && (current.translation ? <span lang="ru" className="collection-flashcard-sub">
            <ContextText text={current.translation} term={current.translationTerm}/>
          </span> : !current.translationTerm && <span className="collection-flashcard-sub">{t("No translation saved yet. Edit this word to add one.")}</span>)}
        </span>
        <span className="flashcard-reveal">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 11a8 8 0 1 1 2 7M4 4v7h7"/></svg>
          {revealed ? t("Show question") : t("Show answer")}
        </span>
      </button>}
      {(complete || revealed) && <div className="collection-practice-actions">
        <button type="button" ref={complete ? face : null} onClick={complete ? restart : markAgain}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 11a8 8 0 1 1 2 7M4 4v7h7"/></svg>
          {t("Practice again")}
        </button>
        <button type="button" className="is-primary" onClick={complete ? onClose : markKnown}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m4 12 5 5L20 6"/></svg>
          {complete ? t("Back to list") : t("I know it")}
        </button>
      </div>}
    </div>
  </section>;
}

function WordRow({word, selecting, checked, onCheck, onTranslate, onJump, canJump, menu}) {
  const [expanded, setExpanded] = useState(false);
  return <li className="collection-word">
    <div className="collection-word-heading">
      {selecting && <input type="checkbox" aria-label={t("Select") + " " + word.word} checked={checked} onChange={onCheck}/>}
      <button type="button" aria-expanded={expanded} aria-controls={"word-context-" + word.id} onClick={() => setExpanded(!expanded)}>
        <span className="collection-word-line">
          <span className="collection-expression" lang="en">
            <strong>{word.word}</strong>
            {word.transcription && <span className="ipa">{word.transcription}</span>}
          </span>
          {word.time > 0 && <time dateTime={"PT" + Math.floor(word.time) + "S"}>{formatTime(word.time)}</time>}
        </span>
        {word.translationTerm && <span className="collection-word-preview" lang="ru">{word.translationTerm}</span>}
      </button>
      {menu}
    </div>
    <div id={"word-context-" + word.id} className="collection-word-detail" hidden={!expanded}>
      <div className="collection-context">
        {(word.context || word.translation) && <h3>{t("Context")}</h3>}
        {(word.context || word.translation) && <div className="collection-context-lines">
          <p><ContextText text={word.context} term={word.word}/></p>
          {word.translation && <p className="collection-translation" lang="ru">
            <ContextText text={word.translation} term={word.translationTerm}/>
          </p>}
        </div>}
        {word.examples && <><h3>{t("Examples")}</h3><p className="examples"><ContextText text={word.examples} term={word.word}/></p></>}
        <details className="collection-translate">
          <summary>{word.translationTerm ? t("Edit translation") : t("Add translation")}</summary>
          <form key={word.translationTerm} onSubmit={event => {
            event.preventDefault();
            const term = new FormData(event.currentTarget).get("translationTerm").trim();
            onTranslate(term);
          }}>
            <input aria-label={t("Word translation")} name="translationTerm" maxLength={160}
              defaultValue={word.translationTerm || ""} placeholder={t("Enter translation or highlight from subtitle")}/>
            <button type="submit">{t("Save")}</button>
          </form>
        </details>
        <div className="collection-word-footer">
          <small className="collection-word-source">{word.title}</small>
          {canJump && <button type="button" className="collection-word-jump" onClick={onJump}>
            {t("Watch at")} {formatTime(word.time || 0)} →
          </button>}
        </div>
      </div>
    </div>
  </li>;
}

export function Collections({collections, setCollections, activeId, onSelect, savedFilms, uploads = [], catalog = {films: [], examples: []}, onDialog}) {
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState([]);
  const [sortBy, setSortBy] = useState("recent");
  const [practicing, setPracticing] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const page = useRef(null);
  const input = useRef(null);
  const group = collections.groups.find(item => item.id === activeId) || favorites;
  const groupName = group.id === favorites.id ? t(group.name) : group.name;
  const words = collections.words.filter(word => word.groupId === group.id).map(item => ({...item, word: item.word.toLowerCase(), translationTerm: item.translationTerm?.toLowerCase()}));
  const search = query.trim().toLowerCase();
  const filtered = words.filter(word => [word.word, word.translation, word.translationTerm, word.context].some(text => text?.toLowerCase().includes(search)));
  const visible = sortBy === "alpha"
    ? [...filtered].sort((a, b) => a.word.localeCompare(b.word, undefined, {sensitivity: "base"}))
    : sortBy === "time"
      ? [...filtered].sort((a, b) => (a.time || 0) - (b.time || 0))
      : [...filtered].reverse();
  const selectedHere = words.filter(word => selected.includes(word.id));

  useEffect(() => {
    const dismiss = event => {
      closeMenus(page.current, event.target.closest(".collection-menu:not(.collection-submenu)"));
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  useEffect(() => { if (searchOpen) input.current.focus(); }, [searchOpen]);

  function choose(id) {
    closeMenus(page.current);
    setListOpen(false);
    onSelect(id);
    setQuery("");
    setSearchOpen(false);
    setSelecting(false);
    setSelected([]);
    setPracticing(false);
  }

  function edit(existing, move = []) {
    onDialog({
      title: existing ? t("Rename collection") : t("Create collection"),
      body: <EditName group={existing} groups={collections.groups} onSubmit={name => {
        const ids = new Set(move.map(word => word.id));
        const id = existing?.id || crypto.randomUUID();
        setCollections(state => ({
          groups: existing || state.groups.some(item => item.id === id)
            ? state.groups.map(item => item.id === id ? {...item, name} : item)
            : [...state.groups, {id, name}],
          words: ids.size ? state.words.map(word => ids.has(word.id) ? {...word, groupId: id} : word) : state.words
        }));
        onDialog(null);
        choose(id);
      }}/>
    });
  }

  function openWordEditor(existing = null) {
    onDialog({
      title: existing ? t("Edit word") : t("Add word to collection") + " " + (group.id === favorites.id ? t(group.name) : group.name),
      body: <WordEditor existing={existing} onSubmit={details => {
        if (existing) {
          setCollections(state => ({
            ...state,
            words: state.words.map(item => item.id === existing.id ? {...item, ...details} : item)
          }));
        } else {
          const entry = {
            id: crypto.randomUUID(),
            groupId: group.id,
            sourceId: "manual:" + group.id,
            title: group.name,
            time: 0,
            ...details
          };
          setCollections(state => ({...state, words: [...state.words, entry]}));
        }
        onDialog(null);
      }}/>
    });
  }

  function jumpToWord(word) {
    const film = findVideoForWord(word, uploads, catalog);
    if (!film) return;
    try {
      sessionStorage.setItem("recue-watch-seek:" + progressIdFor(film), String(word.time || 0));
    } catch {}
    location.hash = watchLink(film);
  }

  function confirm(title, text, run) {
    onDialog({title, body: <><p>{text}</p><button type="button" onClick={() => { run(); onDialog(null); }}>{title}</button>
      <button type="button" onClick={() => onDialog(null)}>{t("Cancel")}</button></>});
  }

  function remove(wordsToDelete) {
    const ids = new Set(wordsToDelete.map(word => word.id));
    setCollections(state => ({...state, words: state.words.filter(word => !ids.has(word.id))}));
    setSelected(current => current.filter(id => !ids.has(id)));
  }

  function moveMenu(toMove) {
    const ids = new Set(toMove.map(word => word.id));
    return <Menu label={t("Move to collection")} nested>
      {collections.groups.filter(item => item.id !== group.id).map(item =>
        <MenuAction key={item.id} run={() => {
          setCollections(state => ({...state, words: state.words.map(word => ids.has(word.id) ? {...word, groupId: item.id} : word)}));
          setSelected([]);
        }}>{item.id === favorites.id ? t(item.name) : item.name}</MenuAction>)}
      <MenuAction run={() => edit(null, toMove)}>{t("Create collection…")}</MenuAction>
    </Menu>;
  }

  return <main id="collections-page" aria-label={t("Collections")} ref={page}>
    <aside aria-label={t("Collection list")}>
      <button type="button" className="collection-switcher" aria-expanded={listOpen}
        aria-controls="collection-list collection-films" onClick={() => setListOpen(!listOpen)}>
        {t("Collections")} ({collections.groups.length})
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2"
          aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg>
      </button>
      <button type="button" id="create-collection" onClick={() => edit()}><img src={asset("recue-create-folder-icon.png")} alt=""/> {t("Create collection")}</button>
      <ul id="collection-list">{collections.groups.map((item, index) => {
        const entries = collections.words.filter(word => word.groupId === item.id);
        return <li key={item.id} className="collection-list-row">
          <button type="button" className="collection-pick" aria-current={item.id === group.id ? "true" : undefined} onClick={() => choose(item.id)}>
            <span className={"collection-icon tone-" + index % 4} aria-hidden="true"><span className={item.id === favorites.id ? "collection-bookmark" : "collection-folder"}/></span><span>{item.id === favorites.id ? t(item.name) : item.name}<small><img src={asset("recue-word-count-icon.png")} alt=""/>{entries.length}</small></span>
          </button>
          <Menu label={t("Options for") + " " + item.name}>
            {item.id !== favorites.id && <MenuAction run={() => edit(item)}>{t("Rename")}</MenuAction>}
            <MenuAction run={() => onDialog({title: t("Share collection"), body: <ShareText value={
              [item.name, ...entries.map(word => [word.word, word.translationTerm || word.translation].filter(Boolean).join(" — "))].join("\n")
            }/>})}>{t("Share collection")}</MenuAction>
            <MenuAction disabled={!entries.length} run={() => downloadCsv(item.name, entries)}>{t("Export CSV")}</MenuAction>
            {item.id !== favorites.id && <MenuAction danger run={() => confirm(t("Delete collection"), t("Saved words will move to Favorites."), () => {
              setCollections(state => ({
                groups: state.groups.filter(other => other.id !== item.id),
                words: state.words.map(word => word.groupId === item.id ? {...word, groupId: favorites.id} : word)
              }));
              choose(item.id === group.id ? favorites.id : group.id);
            })}>{t("Delete collection")}</MenuAction>}
          </Menu>
        </li>;
      })}</ul>
      <section id="collection-films" hidden={!savedFilms.length}><h2>{t("Saved films")}</h2><div>
        {savedFilms.map(film => <a key={watchLink(film)} href={watchLink(film)}>{film.title}</a>)}
      </div></section>
    </aside>
    <section className="collection-current" aria-labelledby="collection-title">
      <div className="collection-header">
        <div className="collection-heading">
          <h1 id="collection-title">
            <button type="button" onClick={() => choose(group.id)} title={t("Back to list")}>
              {practicing && <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m10 5-7 7 7 7M3 12h18"/>
              </svg>}
              {groupName}
            </button>
          </h1>
          <span id="collection-count" aria-label={words.length + " " + t("Saved words")}>{words.length}<img src={asset("recue-word-count-icon.png")} alt=""/></span>
        </div>
        {!practicing && <div className="collection-tools">
          <button type="button" className="collection-tool-btn" onClick={() => openWordEditor(null)}>{t("+ Add word")}</button>
          <button type="button" className="collection-tool-btn is-accent" disabled={!words.length} onClick={() => {
            setListOpen(false);
            setPracticing(true);
          }}>
            {t("Practice")}
          </button>
          <Filter id="word-sort" label="Newest" values={["A–Z", "By time"]} all="Newest"
            selected={{recent: "", alpha: "A–Z", time: "By time"}[sortBy]}
            onSelect={value => setSortBy(value === "A–Z" ? "alpha" : value ? "time" : "recent")}/>
          <button type="button" id="collection-find" aria-label={t("Search words")} aria-expanded={searchOpen} aria-controls="collection-search"
            onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery(""); }}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></button>
          <div id="collection-actions"><Menu label={t("Collection actions")}>
            <MenuAction disabled={!words.length} run={() => setSelecting(true)}>{t("Select multiple words")}</MenuAction>
            <MenuAction disabled={!words.length} run={() => downloadCsv(group.name, words)}>{t("Export CSV")}</MenuAction>
            <MenuAction danger disabled={!words.length} run={() => confirm(t("Delete all words"), t("Remove all saved words from this collection?"), () => remove(words))}>{t("Delete all words")}</MenuAction>
          </Menu></div>
        </div>}
      </div>
      <div className="collection-body">
        {practicing && words.length > 0 ? <FlashcardPractice key={group.id} words={words} groupName={groupName} onClose={() => setPracticing(false)}/> : <>
          <input ref={input} type="search" id="collection-search" placeholder={t("Search saved words")} aria-label={t("Search saved words")} hidden={!searchOpen}
            value={query} onChange={event => setQuery(event.target.value)}/>
          <div id="collection-selection" hidden={!selecting}>
            <span>{selectedHere.length} {t("selected")}</span>
            <button type="button" onClick={() => setSelected(selectedHere.length === words.length ? [] : words.map(word => word.id))}>
              {selectedHere.length === words.length ? t("Clear") : t("Select all")}
            </button>
            {selectedHere.length > 0 && <Menu label={t("Selected word actions")}>{moveMenu(selectedHere)}
              <MenuAction danger run={() => confirm(t("Delete selected"), t("Remove the selected words?"), () => remove(selectedHere))}>{t("Delete selected")}</MenuAction>
            </Menu>}
            <button type="button" onClick={() => { setSelecting(false); setSelected([]); }}>{t("Done")}</button>
          </div>
          <p id="collection-empty" role="status" hidden={visible.length > 0}>{search ? t("No matching words.") : t("Save a word while watching a film, click “+ Add word”, or move words here from another collection.")}</p>
          <ul id="collection-words">{visible.map(word => {
            const matchedFilm = findVideoForWord(word, uploads, catalog);
            return <WordRow key={word.id} word={word} selecting={selecting} checked={selected.includes(word.id)}
              canJump={Boolean(matchedFilm)}
              onJump={() => jumpToWord(word)}
              onCheck={event => {
                const checked = event.target.checked;
                setSelected(current => checked ? [...current, word.id] : current.filter(id => id !== word.id));
              }}
              onTranslate={translationTerm => setCollections(state => ({...state, words: state.words.map(item =>
                item.id === word.id ? {...item, translationTerm} : item)}))}
              menu={<Menu label={t("Options for") + " " + word.word}>
                <MenuAction run={() => openWordEditor(word)}>{t("Edit word")}</MenuAction>
                {moveMenu([word])}
                <MenuAction danger run={() => remove([word])}>{t("Delete word")}</MenuAction>
              </Menu>}/>;
          })}</ul>
        </>}
      </div>
    </section>
  </main>;
}
