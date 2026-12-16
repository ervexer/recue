const assets = import.meta.glob("../../assets/*", {eager: true, query: "?url", import: "default"});
export const asset = name => assets["../../assets/" + name];
export const artwork = cover => cover && (cover.startsWith("assets/") ? asset(cover.slice(7)) : asset(cover) || cover);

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

export const defaultCatalog = {films, examples, genres, levels};

// Older servers return the original title and synopsis only.
const legacyRussian = {
  "spider-man-into-the-spider-verse": {
    title_ru: "Человек-паук: Через вселенные",
    description_ru: "Подросток из Бруклина Майлз Моралес получает суперспособности, а коллайдер открывает проход между вселенными. Чтобы вернуть новых друзей домой, Майлзу предстоит понять, что для него значит быть Человеком-пауком."
  }
};

export function databaseCatalog(data) {
  const films = data.items.filter(item => item.type === "film").map(item => ({
    ...legacyRussian[item.slug], ...item, image: item.slug, hls: item.url,
    audio: item.media_tracks?.audio || [], subtitles: item.media_tracks?.subtitles || []
  }));
  const examples = data.items.filter(item => item.type === "series").map(item => ({
    ...item, id: item.slug, years: item.end_year ? item.year + "–" + item.end_year : String(item.year ?? "")
  }));
  const availableLevels = data.levels.filter(level => levels.includes(level) || films.some(film => film.level === level));
  return {films, examples, genres: data.genres, levels: availableLevels};
}

export function mediaDetails(film, catalog) {
  return [...catalog.examples, ...catalog.films].find(item => item.title.toLowerCase() === film.title.toLowerCase());
}

export function watchLink(film) {
  const section = film.image ? "catalog" : "uploads";
  return "#/watch/" + section + "/" + (film.image ?? film.id);
}

export function getWatchRoute(hash, uploads, catalog) {
  const match = hash.match(/^#\/watch\/(catalog|uploads)\/([\w-]+)$/);
  if (!match) return null;
  const [, section, id] = match;
  const film = section === "catalog" ? catalog.films.find(item => item.image === id)
    : uploads.find(item => String(item.id) === id) || catalog.examples.find(item => item.id === id);
  if (!film) return null;
  const published = film.catalog_slug && catalog.films.find(item => item.slug === film.catalog_slug);
  const details = published || (film.url ? mediaDetails(film, catalog) : film);
  const media = film.url ? film : uploads.findLast(item => item.title.toLowerCase() === film.title.toLowerCase());
  // Only link explicitly published copies from the current user's library.
  const slug = film.slug || film.catalog_slug;
  const related = slug ? uploads.filter(item => item.wordSourceId &&
    (item.catalog_slug === slug || film.url?.includes("/media/" + item.id + "/"))) : [];
  const linkedSources = slug ? ["catalog:" + slug, ...related.map(item => item.wordSourceId)] : [];
  const wordLibrary = film.slug && related.length === 1 ? related[0] : null;
  return {film, details, media, linkedSources, wordLibrary, back: "#/" + section, label: section === "catalog" ? "Catalog" : "My uploads"};
}
