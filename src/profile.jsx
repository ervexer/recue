import {Choice} from "./Choice.jsx";
import {t} from "./i18n.js";
import React, {useLayoutEffect, useRef, useState} from "react";
import {SignOut} from "./auth.jsx";
import {Admin} from "./admin.jsx";
import {levels} from "./media.js";

const defaults = {name: "Guest", englishLevel: "B1", subtitleLanguage: "en"};

export function useProfile(account, updateAccount) {
  const local = !account || account.development;
  const key = "recue-profile-" + (account?.id || "guest");
  const [settings, setSettings] = useState(() => {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
  });
  const profile = {...defaults, ...account, ...(local ? settings : {})};

  async function update(changes) {
    if (!local) return updateAccount(changes);
    const next = {...settings, ...changes};
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep preferences for this session. */ }
    setSettings(next);
  }

  return {profile, update};
}

const icons = {
  Appearance: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 3v18M12 7h7M12 11h9M12 15h8M12 19h5",
  Playback: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM10 8l6 4-6 4Z",
  Activity: "M4 4v16h17M9 15v-4m5 4V5m5 10V8",
  Administration: "M3 5h18v14H3ZM8 5v14m8-14v14M3 10h5m8 0h5M3 14h5m8 0h5"
};

function Setting({name, current, choose, children}) {
  const open = name === current;
  const section = useRef(null);
  useLayoutEffect(() => {
    if (open) section.current.scrollIntoView({block: "nearest"});
  }, [open]);
  return <section ref={section} className="setting-section">
    <button type="button" className="setting-toggle" aria-expanded={open}
      onClick={() => choose(open ? null : name)}>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={icons[name]}/>
      </svg>
      {t(name)}
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="m5 8 5 5 5-5"/>
      </svg>
    </button>
    {open && <div className="settings-content">{children}</div>}
  </section>;
}

export function Profile({onClose, account, profile, update, onSignOut, collections, uploads, preferences, change, ...admin}) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    const drawer = panel.current;
    drawer.showModal();
    return () => drawer.close();
  }, []);
  const [category, choose] = useState(null);
  const section = {current: category, choose};
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const initials = profile.name.trim().split(/\s+/).slice(0, 2)
    .map(word => Array.from(word)[0]).join("").toUpperCase();

  async function save(changes) {
    setBusy(true);
    setError("");
    try {
      await update(changes);
      if ("name" in changes) setEditing(false);
    } catch (failure) {
      setError(failure.message || t("Could not save the profile."));
    } finally {
      setBusy(false);
    }
  }

  function submitName(event) {
    event.preventDefault();
    const field = event.currentTarget.elements.name;
    const name = field.value.trim();
    if (!name) {
      field.setCustomValidity(t("Enter a name."));
      field.reportValidity();
      return;
    }
    void save({name});
  }

  return <dialog ref={panel} className="profile-drawer" aria-labelledby="profile-title"
    onCancel={event => { event.preventDefault(); onClose(); }}
    onClick={event => {
      if (event.target === event.currentTarget || event.target.closest("a[href]")) onClose();
    }}>
    <div className="drawer-body">
      <div className="drawer-top">
        <h1 id="profile-title">{t("Profile")}</h1>
        <button type="button" className="drawer-close" aria-label={t("Close")} onClick={onClose}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M5 5l14 14M19 5 5 19"/>
          </svg>
        </button>
      </div>
      <div className="drawer-scroll">
        {error && <p className="profile-error" role="alert">{error}</p>}
        <section className="profile-summary" aria-label={t("Account")}>
          <div className="profile-avatar" aria-hidden="true">{initials}</div>
          <div className="profile-identity">
            <h2>{profile.name}</h2>
            {profile.email && <p>{profile.email}</p>}
            {account?.role === "admin" && <p className="profile-role">{t("Administrator")}</p>}
          </div>
          {!editing && <button className="profile-button" type="button" disabled={busy}
            onClick={() => setEditing(true)}>{t("Edit profile")}</button>}
          {editing && <form className="profile-edit" onSubmit={submitName}>
            <label>{t("Name")}
              <input name="name" defaultValue={profile.name} maxLength={120} required autoFocus
                onInput={event => event.currentTarget.setCustomValidity("")}/>
            </label>
            <div className="profile-edit-actions">
              <button className="profile-button profile-button--primary" type="submit" disabled={busy}>{t("Save name")}</button>
              <button className="profile-button" type="button" disabled={busy} onClick={() => {
                setEditing(false);
                setError("");
              }}>{t("Cancel")}</button>
            </div>
          </form>}
        </section>
        <div className="profile-row">
          <span>{t("English level")}</span>
          <div className="levels profile-levels" role="group" aria-label={t("English level")}>
            {levels.map(level => <button key={level} type="button" aria-pressed={profile.englishLevel === level}
              disabled={busy} onClick={() => void save({englishLevel: level})}>{level}</button>)}
          </div>
        </div>
        <h2 className="settings-title">{t("Settings")}</h2>
        <Setting name="Appearance" {...section}>
          <div className="profile-row">
            <span>{t("Theme")}</span>
            <div className="theme-choices">{["dark", "light", "system"].map(theme =>
              <button key={theme} aria-pressed={preferences.theme === theme} onClick={() => change({theme})}>
                <span className={"preview " + theme}/>{{dark: t("Dark"), light: t("Light"), system: t("System")}[theme]}
              </button>)}</div>
          </div>
          <div className="profile-row">
            <span>{t("Interface language")}</span>
            <Choice label={t("Interface language")} options={[["en", "English"], ["ru", "Русский"]]}
              value={preferences.language} onChange={language => change({language})}/>
          </div>
        </Setting>
        <Setting name="Playback" {...section}>
          <div className="profile-row">
            <span>{t("Subtitle language")}</span>
            <Choice label={t("Subtitle language")} value={profile.subtitleLanguage ?? "off"} disabled={busy}
              options={[["en", t("English")], ["ru", t("Russian")], ["off", t("Off")]]}
              onChange={next => void save({subtitleLanguage: next === "off" ? null : next})}/>
          </div>
          <label className="profile-row">{t("Pause when selecting a word or phrase")}
            <input type="checkbox" role="switch" checked={preferences.pauseOnWordClick}
              onChange={event => change({pauseOnWordClick: event.target.checked})}/>
          </label>
          <label className="profile-row">{t("Analyze in context with AI immediately")}
            <input type="checkbox" role="switch" checked={preferences.autoAnalyze}
              onChange={event => change({autoAnalyze: event.target.checked})}/>
          </label>
          <label className="profile-row">{t("Subtitle size")}
            <span><input type="range" min="75" max="160" step="5" value={preferences.size}
              onChange={event => change({size: Number(event.target.value)})}/> {preferences.size}%</span>
          </label>
          <div className="profile-row">
            <span>{t("Background")}</span>
            <Choice label={t("Background")} value={preferences.background} onChange={background => change({background})}
              options={[["dark", t("Translucent")], ["black", t("Black")], ["clear", t("Transparent")]]}/>
          </div>
        </Setting>
        <Setting name="Activity" {...section}>
          <dl className="profile-activity">
            <div className="profile-row"><dt>{t("Saved words")}</dt><dd>{collections.words.length}</dd></div>
            <div className="profile-row"><dt>{t("Collections")}</dt><dd>{collections.groups.length}</dd></div>
            <div className="profile-row"><dt>{t("Uploaded videos")}</dt><dd>{uploads.length}</dd></div>
          </dl>
          <div className="profile-panel-footer">
            <a href="#/collections">{t("View collections")} <span aria-hidden="true">→</span></a>
          </div>
        </Setting>
        {account?.role === "admin" && <Setting name="Administration" {...section}>
          <Admin {...admin} uploads={uploads}/>
        </Setting>}
      </div>
      <div className="drawer-footer"><SignOut onSignOut={onSignOut}/></div>
    </div>
  </dialog>;
}
