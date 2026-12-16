import {Choice} from "./Choice.jsx";
import {t} from "./i18n.js";
import React, {useState} from "react";
import {publishUpload} from "./media.js";

export function Admin({catalog, uploads, editable, refresh, onDelete}) {
  const [selected, select] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const ready = uploads.filter(item => item.hls && !catalog.films.some(film => film.url?.includes("/media/" + item.id + "/")));
  if (!editable) return <p>{t("Catalog database unavailable")}</p>;

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const details = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setMessage("");
    try {
      if (selected.image) {
        const response = await fetch("/api/catalog/" + selected.image, {
          method: "PATCH", headers: {"Content-Type": "application/json"}, body: JSON.stringify(details)
        });
        if (!response.ok) throw new Error(t("Could not update film."));
      } else {
        await publishUpload(selected.id, details);
      }
      select(null);
      await refresh();
      setMessage(t("Catalog updated."));
    } catch (error) {
      setMessage(t(error.message));
    } finally {
      setBusy(false);
    }
  }

  return <div className="admin">
    {message && <p role="status">{message}</p>}
    {selected ? <form className="collection-word-form" onSubmit={submit}>
      <label>{t("Film title")}<input name="title" required maxLength="255" defaultValue={selected.originalTitle || selected.title}/></label>
      <label>{t("Russian title")}<input name="title_ru" maxLength={255} defaultValue={selected.title_ru || ""}/></label>
      <label>{t("English synopsis")}<textarea name="description" maxLength={1000} defaultValue={selected.originalDescription || ""}/></label>
      <label>{t("Russian synopsis")}<textarea name="description_ru" maxLength={1000} defaultValue={selected.description_ru || ""}/></label>
      {!selected.image && <label>{t("URL slug")}<input name="slug" required maxLength={255} pattern="[a-z0-9]+(-[a-z0-9]+)*"
        placeholder="film-name" defaultValue={selected.catalog_slug || selected.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}/></label>}
      <label>{t("Release year")}<input type="number" name="year" required min="1880" max="2200" defaultValue={selected.year}/></label>
      <div>{t("Genre")}<Choice label={t("Genre")} name="genre" defaultValue={selected.genre}
        options={catalog.genres.map(genre => [genre, t(genre)])}/></div>
      <div>{t("English level")}<Choice label={t("English level")} name="level" defaultValue={selected.level || "B1"}
        options={catalog.levels.map(level => [level, level])}/></div>
      <div className="profile-edit-actions">
        <button disabled={busy} type="submit">{selected.image ? t("Save changes") : t("Publish to catalog")}</button>
        <button type="button" disabled={busy} onClick={() => select(null)}>{t("Cancel")}</button>
      </div>
    </form> : <>
      <h3>{t("Ready to publish")}</h3>
      {!ready.length && <a href="#/uploads">{t("Upload a film")}</a>}
      {ready.map(item => <div className="profile-row" key={item.id}><strong>{item.title}</strong>
        <button className="profile-button" onClick={() => { select(item); setMessage(""); }}>{t("Publish")}</button></div>)}
      <h3>{t("Catalog")}</h3>
      {catalog.films.map(film => <div className="profile-row" key={film.image}>
        <strong>{film.title} · {film.year} · {film.level}</strong>
        <button className="profile-button" onClick={() => { select(film); setMessage(""); }}>{t("Edit")}</button>
        <button className="profile-button" onClick={() => onDelete(film)}>{t("Unpublish")}</button>
      </div>)}
    </>}
  </div>;
}
