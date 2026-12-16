import {t} from "./i18n.js";
import {folderPath} from "./upload-folders.js";

export const matchesQuery = (film, query) => [
  film.title, film.originalTitle, film.title_ru, film.genre, t(film.genre),
  ...(film.genres || []).flatMap(genre => [genre, t(genre)])
].join(" ").toLowerCase().includes(query.trim().toLowerCase());

export function libraryVideos(uploads, examples) {
  const titles = new Set(uploads.map(item => item.title.toLowerCase()));
  return [...uploads, ...examples.filter(item => !titles.has(item.title.toLowerCase()))];
}

export function searchLibrary(query, catalog, uploads, folders = [], tasks = []) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  const films = catalog.films.filter(item => matchesQuery(item, term))
    .map(item => ({item, title: item.title, detail: [item.year, item.level].filter(Boolean).join(" · ")}));
  const groups = [{label: "Catalog", rows: films}];
  if (uploads) {
    const byId = new Map(folders.map(folder => [folder.id, folder]));
    const path = id => folderPath(byId, id).map(item => item.name).join(" / ");
    const videos = libraryVideos(uploads, catalog.examples).filter(item => matchesQuery(item, term))
      .map(item => ({item, title: item.title, detail: path(item.folderId)}));
    for (const task of tasks) {
      if (task.title.toLowerCase().includes(term)) {
        videos.push({folderId: task.folderId, title: task.title, detail: path(task.folderId) || t("My uploads")});
      }
    }
    const matches = folders.filter(folder => folder.name.toLowerCase().includes(term))
      .map(folder => ({folderId: folder.id, title: folder.name, detail: path(folder.parentId) || t("My uploads")}));
    groups.push({label: "My uploads", rows: videos}, {label: "Folders", rows: matches});
  }
  return groups.filter(group => group.rows.length);
}
