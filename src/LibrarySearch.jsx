import React, {useEffect, useRef, useState} from "react";
import {t} from "./i18n.js";
import {watchLink} from "./media.js";
import {searchLibrary} from "./library-search.js";

export function LibrarySearch({catalog, uploads, folders, tasks, onFolder, query, onQuery, loading}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef(null);
  const toggle = useRef(null);
  const list = useRef(null);
  const groups = React.useMemo(() => searchLibrary(query, catalog, uploads, folders, tasks),
    [query, catalog, uploads, folders, tasks]);
  const rows = groups.flatMap(group => group.rows);
  const expanded = open && Boolean(query.trim());
  const label = t(uploads ? "Search films, uploads and folders" : "Search films by title or genre");

  function close(restoreFocus = false) {
    setOpen(false);
    onQuery("");
    setActive(-1);
    if (restoreFocus) toggle.current.focus({preventScroll: true});
  }

  useEffect(() => {
    if (!open) return;
    input.current.focus({preventScroll: true});
    const dismiss = event => {
      if (!input.current?.form?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);

  useEffect(() => {
    if (active < 0) return;
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block: "nearest"});
  }, [active]);

  function choose(row) {
    close(true);
    if (row.item) location.hash = uploads ? watchLink(row.item) : "#/login";
    else onFolder(row.folderId);
  }

  function submit(event) {
    event.preventDefault();
    if (!expanded) return;
    if (rows.length) choose(rows[active] || rows[0]);
    else input.current.focus();
  }

  function keyDown(event) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      close(true);
    } else if (rows.length && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      setActive(event.key === "ArrowDown" ? (active + 1) % rows.length :
        active <= 0 ? rows.length - 1 : active - 1);
    }
  }

  let index = -1;
  return <form className="header-search" role="search" onSubmit={submit} onKeyDown={keyDown}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}>
    <button ref={toggle} id="find" type="button" aria-label={t("Search")} aria-expanded={open}
      aria-controls="header-search-panel" onClick={() => open ? close(true) : setOpen(true)}>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="10" cy="10" r="6"/>
        <path d="m14.25 14.25 5.25 5.25"/>
      </svg>
    </button>
    <div id="header-search-panel" hidden={!open}>
      <input ref={input} id="header-search-input" type="search" role="combobox" aria-label={label}
        aria-expanded={expanded} aria-controls={expanded ? "library-results" : undefined} aria-autocomplete="list"
        aria-activedescendant={rows[active] ? "search-item-" + active : undefined}
        placeholder={label} autoComplete="off"
        value={query} onChange={event => {
          onQuery(event.target.value);
          setActive(-1);
          if (list.current) list.current.scrollTop = 0;
        }}/>
      {expanded && <div ref={list} className="library-results" id="library-results" role="listbox" aria-label={label}
        onMouseDown={event => event.preventDefault()}>
        {groups.map(group => <div key={group.label} role="group" aria-label={t(group.label)}>
          <div className="result-heading" aria-hidden="true">{t(group.label)} <span>{group.rows.length}</span></div>
          {group.rows.map(row => {
            const i = ++index;
            return <div key={i} id={"search-item-" + i} role="option" aria-selected={active === i}
              onMouseMove={() => setActive(i)} onClick={() => choose(row)}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
                <path d={group.label === "Folders" ? "M2 6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"
                  : "M3 5h18v14H3z M10 9v6l5-3Z"}/>
              </svg>
              <span>{row.title}{row.detail && <small>{row.detail}</small>}</span>
              <span className="result-arrow" aria-hidden="true">↗</span>
            </div>;
          })}
        </div>)}
        {!rows.length && <p role="status">{t(loading ? "Loading…" : "No results found.")}</p>}
      </div>}
    </div>
  </form>;
}
