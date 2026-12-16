import React, {useEffect, useId, useLayoutEffect, useRef, useState} from "react";

export function Choice({label, options, value, onChange, disabled, name, defaultValue}) {
  const id = useId();
  const field = useRef(null);
  const menu = useRef(null);
  const [local, setLocal] = useState(defaultValue ?? options[0]?.[0]);
  const selected = value ?? local;
  const [active, highlight] = useState(null);
  const open = active !== null;
  const index = Math.max(0, options.findIndex(([key]) => key === selected));

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = field.current.getBoundingClientRect();
      const bounds = field.current.closest(".drawer-scroll")?.getBoundingClientRect();
      const below = (bounds?.bottom ?? window.innerHeight) - rect.bottom;
      const spaceAbove = rect.top - (bounds?.top ?? 0);
      const above = below < Math.min(menu.current.scrollHeight + 16, 300) && spaceAbove > below;
      menu.current.classList.toggle("opens-up", above);
      menu.current.style.maxHeight = Math.min(300, Math.max(80, (above ? spaceAbove : below) - 16)) + "px";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = event => { if (!field.current.contains(event.target)) highlight(null); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useLayoutEffect(() => {
    menu.current?.children[active]?.scrollIntoView({block: "nearest"});
  }, [active]);

  function choose(i) {
    highlight(null);
    const next = options[i][0];
    setLocal(next);
    if (next !== selected) onChange?.(next);
  }

  function keyDown(event) {
    switch (event.key) {
      case "Escape":
        if (!open) return;
        event.stopPropagation();
        highlight(null);
        break;
      case "ArrowDown": highlight(open ? Math.min(active + 1, options.length - 1) : index); break;
      case "ArrowUp": highlight(open ? Math.max(0, active - 1) : index); break;
      case "Home": highlight(0); break;
      case "End": highlight(options.length - 1); break;
      case "Enter": case " ": open ? choose(active) : highlight(index); break;
      default: return;
    }
    event.preventDefault();
  }

  return <div className="choice" ref={field}>
    {name && <input type="hidden" name={name} value={selected}/>}
    <button role="combobox" type="button" aria-label={label} disabled={disabled}
      aria-expanded={open} aria-controls={id} aria-activedescendant={open ? id + active : undefined}
      onKeyDown={keyDown} onBlur={() => highlight(null)}
      onClick={event => { event.currentTarget.focus(); highlight(open ? null : index); }}>
      {options[index]?.[1]}
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m5 8 5 5 5-5"/></svg>
    </button>
    {open && <div className="choice-menu" role="listbox" id={id} aria-label={label} ref={menu}
      onMouseDown={event => event.preventDefault()}>
      {options.map(([key, text], i) => <div key={key} role="option" id={id + i}
        aria-selected={selected === key} className={i === active ? "highlighted" : ""}
        onMouseMove={() => highlight(i)} onClick={() => choose(i)}>
        {text}
        {selected === key && <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m4 10 4 4 8-9"/></svg>}
      </div>)}
    </div>}
  </div>;
}
