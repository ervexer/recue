import React, {useState} from "react";
import {SignOut} from "./auth.jsx";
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

export function Profile({account, profile, update, onSignOut, collections, uploads}) {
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
      setError(failure.message || "Could not save the profile.");
    } finally {
      setBusy(false);
    }
  }

  function submitName(event) {
    event.preventDefault();
    const field = event.currentTarget.elements.name;
    const name = field.value.trim();
    if (!name) {
      field.setCustomValidity("Enter a name.");
      field.reportValidity();
      return;
    }
    void save({name});
  }

  return <main className="profile-page" aria-labelledby="profile-title">
    <h1 id="profile-title">Profile</h1>
    <section className="profile-summary" aria-label="Account">
      <div className="profile-avatar" aria-hidden="true">{initials}</div>
      <div className="profile-identity">
        <h2>{profile.name}</h2>
        {profile.email && <p>{profile.email}</p>}
        {account?.role === "admin" && <p className="profile-role">Administrator</p>}
      </div>
      {account ? !editing && <button className="profile-button" type="button" disabled={busy}
        onClick={() => setEditing(true)}>Edit profile</button>
        : <div className="profile-auth-links">
          <a className="profile-button profile-button--primary" href="#/login">Sign in</a>
          <a className="profile-button" href="#/register">Create account</a>
        </div>}
      {editing && <form className="profile-edit" onSubmit={submitName}>
        <label>Name
          <input name="name" defaultValue={profile.name} maxLength={120} required autoFocus
            onInput={event => event.currentTarget.setCustomValidity("")}/>
        </label>
        <div className="profile-edit-actions">
          <button className="profile-button profile-button--primary" type="submit" disabled={busy}>Save name</button>
          <button className="profile-button" type="button" disabled={busy} onClick={() => {
            setEditing(false);
            setError("");
          }}>Cancel</button>
        </div>
      </form>}
    </section>
    {error && <p className="profile-error" role="alert">{error}</p>}

    <div className="profile-grid">
      <section className="profile-panel" aria-labelledby="profile-settings-title">
        <h2 id="profile-settings-title">Settings</h2>
        <div className="profile-row">
          <span>English level</span>
          <div className="levels profile-levels" role="group" aria-label="English level">
            {levels.map(level => <button key={level} type="button" aria-pressed={profile.englishLevel === level}
              disabled={busy} onClick={() => void save({englishLevel: level})}>{level}</button>)}
          </div>
        </div>
        <label className="profile-row" htmlFor="profile-subtitles">
          Subtitle language
          <select id="profile-subtitles" value={profile.subtitleLanguage ?? "off"} disabled={busy}
            onChange={event => void save({subtitleLanguage: event.target.value === "off" ? null : event.target.value})}>
            <option value="en">English</option>
            <option value="ru">Russian</option>
            <option value="off">Off</option>
          </select>
        </label>
        {account && <div className="profile-panel-footer"><SignOut onSignOut={onSignOut}/></div>}
      </section>

      <section className="profile-panel" aria-labelledby="profile-activity-title">
        <h2 id="profile-activity-title">Activity</h2>
        <dl className="profile-activity">
          <div className="profile-row"><dt>Saved words</dt><dd>{collections.words.length}</dd></div>
          <div className="profile-row"><dt>Collections</dt><dd>{collections.groups.length}</dd></div>
          <div className="profile-row"><dt>Uploaded videos</dt><dd>{uploads.length}</dd></div>
        </dl>
        <div className="profile-panel-footer">
          <a href="#/collections">View collections <span aria-hidden="true">→</span></a>
        </div>
      </section>
    </div>
  </main>;
}
