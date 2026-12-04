const assets = import.meta.glob("../assets/*", {eager: true, query: "?url", import: "default"});
export const asset = name => assets["../assets/" + name];

export const films = [
  {image: "titanic", title: "Titanic", genre: "Romantic drama", genres: ["Drama", "Romance"], year: 1997, level: "B1"},
  {image: "shutter-island", title: "Shutter Island", genre: "Psychological thriller", genres: ["Mystery", "Thriller"], year: 2010, level: "B2"},
  {image: "inception", title: "Inception", genre: "Sci-fi thriller", genres: ["Action", "Sci-fi", "Thriller"], year: 2010, level: "C1"},
  {image: "interstellar", title: "Interstellar", genre: "Sci-fi adventure", genres: ["Adventure", "Drama", "Sci-fi"], year: 2014, level: "B2"},
  {image: "the-dark-knight", title: "The Dark Knight", genre: "Crime thriller", genres: ["Action", "Crime", "Thriller"], year: 2008, level: "B2"}
];
export const examples = [
  {id: "gravity-falls", cover: "gravity-falls.jpg", title: "Gravity Falls", level: "B1", genre: "Animation / Adventure", years: "2012–2016", seasons: 2},
  {id: "supernatural", cover: "supernatural.jpg", title: "Supernatural", level: "B2", genre: "Fantasy / Horror", years: "2005–2020", seasons: 15}
];

export const levels = ["A2", "B1", "B2", "C1"];
export const genres = [...new Set([
  "Animation", "Biography", "Comedy", "Coming-of-age", "Documentary", "Family",
  "Fantasy", "Film noir", "Historical drama", "Horror", "Musical", "Romantic comedy",
  "Sports", "Survival", "War", "Western", ...films.flatMap(film => [film.genre, ...film.genres])
])].sort();

export function mediaDetails(film) {
  return [...examples, ...films].find(item => item.title.toLowerCase() === film.title.toLowerCase());
}

export function watchLink(film) {
  const section = film.image ? "catalog" : "uploads";
  return "#/watch/" + section + "/" + (film.image ?? film.id);
}

export function getWatchRoute(hash, uploads) {
  const match = hash.match(/^#\/watch\/(catalog|uploads)\/([\w-]+)$/);
  if (!match) return null;
  const [, section, id] = match;
  const film = section === "catalog" ? films.find(item => item.image === id)
    : uploads.find(item => String(item.id) === id) || examples.find(item => item.id === id);
  if (!film) return null;
  const details = film.url ? mediaDetails(film) : film;
  const media = film.url ? film : uploads.findLast(item => item.title.toLowerCase() === film.title.toLowerCase());
  return {film, details, media, back: "#/" + section, label: section === "catalog" ? "Catalog" : "My uploads"};
}

async function subtitleBlob(file) {
  let content = (await file.text()).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!content.startsWith("WEBVTT")) {
    content = "WEBVTT\n\n" + content.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  }
  return new Blob([content], {type: "text/vtt"});
}

export async function createUpload({title, source, en, ru}) {
  const subtitles = await Promise.all([en, ru].map(file => file && subtitleBlob(file)));
  const tracks = {};
  if (subtitles[0]) tracks.en = URL.createObjectURL(subtitles[0]);
  if (subtitles[1]) tracks.ru = URL.createObjectURL(subtitles[1]);
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  return {title, url, tracks, wordSourceId: crypto.randomUUID()};
}

export function formatTime(time) {
  const seconds = Math.floor(time);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
