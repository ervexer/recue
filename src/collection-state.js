export const favorites = {id: "favorites", name: "Favorites"};

export function isCollectionState(state) {
  if (!Array.isArray(state?.groups) || !Array.isArray(state.words)) return false;

  const groupIds = new Set();
  for (const group of state.groups) {
    if (!group || typeof group.id !== "string" || typeof group.name !== "string" ||
        (group.source !== undefined && typeof group.source !== "string") || groupIds.has(group.id)) return false;
    groupIds.add(group.id);
  }
  if (!groupIds.has(favorites.id)) return false;

  const wordIds = new Set();
  for (const word of state.words) {
    if (!word || typeof word.id !== "string" || typeof word.word !== "string" ||
        typeof word.sourceId !== "string" || typeof word.title !== "string" ||
        typeof word.context !== "string" ||
        (word.translation !== undefined && typeof word.translation !== "string") ||
        (word.translationTerm !== undefined && typeof word.translationTerm !== "string") ||
        !Number.isFinite(word.time) || !groupIds.has(word.groupId) || wordIds.has(word.id)) return false;
    wordIds.add(word.id);
  }
  return true;
}
