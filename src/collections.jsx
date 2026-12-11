import React, {useEffect, useRef, useState} from "react";
import {asset, formatTime, watchLink} from "./media.js";
import {favorites} from "./collection-state.js";

export function saveWord(state, film, sourceId, details) {
  if (state.words.some(note => note.sourceId === sourceId && note.time === details.time &&
    note.word.toLowerCase() === details.word.toLowerCase())) return state;
  const name = film.title.trim();
  const source = name.toLowerCase();
  const known = state.groups.find(item => item.source === source) ||
    state.groups.find(item => item.name.toLowerCase() === source);
  const group = known || {id: "film-" + details.id, name, source};
  return {
    groups: known ? state.groups : [...state.groups, group],
    words: [...state.words, {...details, sourceId, title: film.title, groupId: group.id}]
  };
}

function findVideoForWord(word, uploads = [], catalog = {films: [], examples: []}) {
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
      input.current.setCustomValidity(name ? "A collection with this name already exists." : "Enter a collection name.");
      input.current.reportValidity();
      return;
    }
    onSubmit(name);
  }}>
    <input ref={input} required maxLength={80} defaultValue={group?.name || ""} aria-label="Collection name"
      placeholder="Collection name" onInput={() => input.current.setCustomValidity("")}/>
    <button type="submit">{group ? "Save name" : "Create collection"}</button>
  </form>;
}

function WordEditor({existing, onSubmit}) {
  return <form className="collection-word-form" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const word = String(form.get("word") || "").trim();
    const translationTerm = String(form.get("translationTerm") || "").trim();
    const context = String(form.get("context") || "").trim();
    const translation = String(form.get("translation") || "").trim();
    if (!word) {
      const field = event.currentTarget.elements.word;
      field.setCustomValidity("Enter a word or phrase.");
      field.reportValidity();
      return;
    }
    onSubmit({word, translationTerm, context: context || word, translation});
  }}>
    <label>Word or phrase
      <input name="word" required maxLength={160} defaultValue={existing?.word || ""} placeholder="e.g. blindfold"
        onInput={event => event.currentTarget.setCustomValidity("")}/>
    </label>
    <label>Translation
      <input name="translationTerm" maxLength={160} defaultValue={existing?.translationTerm || ""} placeholder="e.g. повязка на глаза"/>
    </label>
    <label>Context sentence
      <textarea name="context" rows={2} maxLength={500} defaultValue={existing?.context || ""} placeholder="Original sentence or dialogue line"/>
    </label>
    <label>Context translation <small>(optional)</small>
      <textarea name="translation" rows={2} maxLength={500} defaultValue={existing?.translation || ""} placeholder="Translation of the full line"/>
    </label>
    <button type="submit">{existing ? "Save changes" : "Add word"}</button>
  </form>;
}

function ShareText({value}) {
  const text = useRef(null);
  const [copied, setCopied] = useState(false);
  return <>
    <textarea ref={text} rows={7} readOnly aria-label="Collection text" value={value}/>
    <button type="button" onClick={async () => {
      text.current.select();
      try {
        await navigator.clipboard.writeText(value);
        setCopied(true);
      } catch {
        setCopied(document.execCommand("copy"));
      }
    }}>{copied ? "Copied" : "Copy collection"}</button>
  </>;
}

function ContextText({text, term}) {
  if (!term || !text) return text;
  const needle = term.toLowerCase();
  const haystack = text.toLowerCase();
  const position = haystack.indexOf(needle);
  if (position < 0) return text;
  return <>{text.slice(0, position)}<mark className="word-highlight">{text.slice(position, position + term.length)}</mark>
    {text.slice(position + term.length)}</>;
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

  return <section className="collection-practice" aria-label={"Practice " + groupName}>
    <div className="collection-practice-bar">
      <span>Learned: <strong>{known} / {total}</strong></span>
      <div className="collection-practice-tools">
        {queue.length > 1 && <button type="button" onClick={shuffle}>Shuffle</button>}
        <button type="button" onClick={onClose}>Exit practice</button>
      </div>
    </div>
    {!current ? <div className="collection-practice-done">
      <h2>All {total} words reviewed!</h2>
      <p>Great job practicing “{groupName}”.</p>
      <div className="collection-practice-actions">
        <button type="button" className="is-primary" onClick={restart}>Practice again</button>
        <button type="button" onClick={onClose}>Back to list</button>
      </div>
    </div> : <div className="collection-flashcard">
      <button type="button" className="collection-flashcard-face" onClick={() => setRevealed(value => !value)}>
        <span className="collection-flashcard-hint">{revealed ? "Answer" : "Click card to reveal translation"}</span>
        <strong className="collection-flashcard-word">{current.word}</strong>
        {current.context && current.context !== current.word && <p className="collection-flashcard-context">
          <ContextText text={current.context} term={current.word}/>
        </p>}
        {revealed && <div className="collection-flashcard-answer" lang="ru">
          {(current.translationTerm || current.translation)
            ? <>
              {current.translationTerm && <p className="collection-flashcard-term">{current.translationTerm}</p>}
              {current.translation && <p className="collection-flashcard-sub">
                <ContextText text={current.translation} term={current.translationTerm}/>
              </p>}
            </>
            : <p className="collection-flashcard-empty">No translation saved yet. Edit this word to add one.</p>}
        </div>}
      </button>
      <div className="collection-practice-actions">
        {!revealed ? <button type="button" className="is-primary" onClick={() => setRevealed(true)}>Show answer</button> : <>
          <button type="button" onClick={markAgain}>Practice again</button>
          <button type="button" className="is-primary" onClick={markKnown}>I know it</button>
        </>}
      </div>
    </div>}
  </section>;
}

function WordRow({word, selecting, checked, onCheck, onTranslate, onJump, canJump, menu}) {
  const [expanded, setExpanded] = useState(false);
  return <li className="collection-word">
    <div className="collection-word-heading">
      {selecting && <input type="checkbox" aria-label={"Select " + word.word} checked={checked} onChange={onCheck}/>}
      <button type="button" aria-expanded={expanded} aria-controls={"word-context-" + word.id} onClick={() => setExpanded(!expanded)}>
        <span className="collection-word-line">
          <strong>{word.word}</strong>
          {word.time > 0 && <time dateTime={"PT" + Math.floor(word.time) + "S"}>{formatTime(word.time)}</time>}
        </span>
        {(word.translationTerm || word.translation) && <span className="collection-word-preview" lang="ru">{word.translationTerm || word.translation}</span>}
      </button>
      {menu}
    </div>
    <div id={"word-context-" + word.id} className="collection-word-detail">
      <div className="collection-context">
        <h3>Context</h3>
        <div className="collection-context-lines">
          <p><ContextText text={word.context} term={word.word}/></p>
          {word.translation && <p className="collection-translation" lang="ru">
            <ContextText text={word.translation} term={word.translationTerm}/>
          </p>}
        </div>
        <details className="collection-translate">
          <summary>{word.translationTerm ? "Edit translation" : "Add translation"}</summary>
          <form key={word.translationTerm} onSubmit={event => {
            event.preventDefault();
            const term = new FormData(event.currentTarget).get("translationTerm").trim();
            onTranslate(term);
          }}>
            <input aria-label="Word translation" name="translationTerm" maxLength={160}
              defaultValue={word.translationTerm || ""} placeholder="Enter translation or highlight from subtitle"/>
            <button type="submit">Save</button>
          </form>
        </details>
        <div className="collection-word-footer">
          <small className="collection-word-source">{word.title}</small>
          {canJump && <button type="button" className="collection-word-jump" onClick={onJump}>
            Watch at {formatTime(word.time || 0)} →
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
  const [showRussian, setShowRussian] = useState(true);
  const [sortBy, setSortBy] = useState("recent");
  const [practicing, setPracticing] = useState(false);
  const page = useRef(null);
  const input = useRef(null);
  const group = collections.groups.find(item => item.id === activeId) || favorites;
  const words = collections.words.filter(word => word.groupId === group.id);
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
    onSelect(id);
    setQuery("");
    setSearchOpen(false);
    setSelecting(false);
    setSelected([]);
    setPracticing(false);
  }

  function edit(existing, move = []) {
    onDialog({
      title: existing ? "Rename collection" : "Create collection",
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
      title: existing ? "Edit word" : "Add word to " + group.name,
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
      <button type="button" onClick={() => onDialog(null)}>Cancel</button></>});
  }

  function remove(wordsToDelete) {
    const ids = new Set(wordsToDelete.map(word => word.id));
    setCollections(state => ({...state, words: state.words.filter(word => !ids.has(word.id))}));
    setSelected(current => current.filter(id => !ids.has(id)));
  }

  function moveMenu(toMove) {
    const ids = new Set(toMove.map(word => word.id));
    return <Menu label="Move to collection" nested>
      {collections.groups.filter(item => item.id !== group.id).map(item =>
        <MenuAction key={item.id} run={() => {
          setCollections(state => ({...state, words: state.words.map(word => ids.has(word.id) ? {...word, groupId: item.id} : word)}));
          setSelected([]);
        }}>{item.name}</MenuAction>)}
      <MenuAction run={() => edit(null, toMove)}>Create collection…</MenuAction>
    </Menu>;
  }

  return <main id="collections-page" aria-label="Collections" ref={page}>
    <aside aria-label="Collection list">
      <button type="button" id="create-collection" onClick={() => edit()}><img src={asset("recue-create-folder-icon.png")} alt=""/> Create collection</button>
      <ul id="collection-list">{collections.groups.map((item, index) => {
        const entries = collections.words.filter(word => word.groupId === item.id);
        return <li key={item.id} className="collection-list-row">
          <button type="button" className="collection-pick" aria-current={item.id === group.id ? "true" : undefined} onClick={() => choose(item.id)}>
            <span className={"collection-icon tone-" + index % 4} aria-hidden="true"><span className={item.id === favorites.id ? "collection-bookmark" : "collection-folder"}/></span><span>{item.name}<small><img src={asset("recue-word-count-icon.png")} alt=""/>{entries.length}</small></span>
          </button>
          <Menu label={"Options for " + item.name}>
            {item.id !== favorites.id && <MenuAction run={() => edit(item)}>Rename</MenuAction>}
            <MenuAction run={() => onDialog({title: "Share collection", body: <ShareText value={
              [item.name, ...entries.map(word => [word.word, word.translationTerm || word.translation].filter(Boolean).join(" — "))].join("\n")
            }/>})}>Share collection</MenuAction>
            <MenuAction disabled={!entries.length} run={() => downloadCsv(item.name, entries)}>Export CSV</MenuAction>
            {item.id !== favorites.id && <MenuAction danger run={() => confirm("Delete collection", "Saved words will move to Favorites.", () => {
              setCollections(state => ({
                groups: state.groups.filter(other => other.id !== item.id),
                words: state.words.map(word => word.groupId === item.id ? {...word, groupId: favorites.id} : word)
              }));
              choose(item.id === group.id ? favorites.id : group.id);
            })}>Delete collection</MenuAction>}
          </Menu>
        </li>;
      })}</ul>
      <section id="collection-films" hidden={!savedFilms.length}><h2>Saved films</h2><div>
        {savedFilms.map(film => <a key={watchLink(film)} href={watchLink(film)}>{film.title}</a>)}
      </div></section>
    </aside>
    <section className="collection-current" aria-labelledby="collection-title">
      <div className="collection-header">
        <div className="collection-heading"><h1 id="collection-title">{group.name}</h1><span id="collection-count" aria-label={words.length + " saved words"}>{words.length}<img src={asset("recue-word-count-icon.png")} alt=""/></span></div>
        <div className="collection-tools">
          <button type="button" className="collection-tool-btn" onClick={() => openWordEditor(null)}>+ Add word</button>
          <button type="button" className="collection-tool-btn is-accent" disabled={!words.length} onClick={() => setPracticing(value => !value)}>
            {practicing ? "Word list" : "Practice"}
          </button>
          {!practicing && <>
            <select className="collection-sort" aria-label="Sort words" value={sortBy} onChange={event => setSortBy(event.target.value)}>
              <option value="recent">Newest</option>
              <option value="alpha">A–Z</option>
              <option value="time">By time</option>
            </select>
            <button type="button" id="collection-find" aria-label="Search words" aria-expanded={searchOpen} aria-controls="collection-search"
              onClick={() => { setSearchOpen(!searchOpen); if (searchOpen) setQuery(""); }}><i className="lens"/></button>
            <div id="collection-actions"><Menu label="Collection actions">
              <MenuAction disabled={!words.length} run={() => setSelecting(true)}>Select multiple words</MenuAction>
              <MenuAction disabled={!words.length} run={() => downloadCsv(group.name, words)}>Export CSV</MenuAction>
              <MenuAction danger disabled={!words.length} run={() => confirm("Delete all words", "Remove all saved words from this collection?", () => remove(words))}>Delete all words</MenuAction>
            </Menu></div>
          </>}
        </div>
      </div>
      <div className="collection-body">
        {practicing && words.length > 0 ? <FlashcardPractice key={group.id} words={words} groupName={group.name} onClose={() => setPracticing(false)}/> : <>
          <input ref={input} type="search" id="collection-search" placeholder="Search saved words" aria-label="Search saved words" hidden={!searchOpen}
            value={query} onChange={event => setQuery(event.target.value)}/>
          <div id="collection-selection" hidden={!selecting}>
            <span>{selectedHere.length} selected</span>
            <button type="button" onClick={() => setSelected(selectedHere.length === words.length ? [] : words.map(word => word.id))}>
              {selectedHere.length === words.length ? "Clear" : "Select all"}
            </button>
            {selectedHere.length > 0 && <Menu label="Selected word actions">{moveMenu(selectedHere)}
              <MenuAction danger run={() => confirm("Delete selected", "Remove the selected words?", () => remove(selectedHere))}>Delete selected</MenuAction>
            </Menu>}
            <button type="button" onClick={() => { setSelecting(false); setSelected([]); }}>Done</button>
          </div>
          <p id="collection-empty" role="status" hidden={visible.length > 0}>{search ? "No matching words." : "Save a word while watching a film, click “+ Add word”, or move words here from another collection."}</p>
          <ul id="collection-words" className={showRussian ? undefined : "hide-russian"}>{visible.map(word => {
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
              menu={<Menu label={"Options for " + word.word}>
                <MenuAction run={() => openWordEditor(word)}>Edit word</MenuAction>
                {moveMenu([word])}
                <MenuAction danger run={() => remove([word])}>Delete word</MenuAction>
              </Menu>}/>;
          })}</ul>
          <details id="collection-translations" hidden={!words.some(word => word.translation || word.translationTerm)}>
            <summary>Subtitle display</summary>
            <label><input type="checkbox" id="collection-russian" checked={showRussian} onChange={event => setShowRussian(event.target.checked)}/> Show Russian context</label>
          </details>
        </>}
      </div>
    </section>
  </main>;
}
