export const MAX_UPLOAD_FOLDER_DEPTH = 3;

export function folderPath(folders, id) {
  const path = [];
  const find = key => folders instanceof Map ? folders.get(key) : folders.find(item => item.id === key);
  let folder = find(id);
  while (folder && path.length < MAX_UPLOAD_FOLDER_DEPTH) {
    path.unshift(folder);
    folder = find(folder.parentId);
  }
  return path;
}

export function removeUploadFolder(library, folder) {
  const children = new Map();
  for (const item of library.folders) {
    if (!children.has(item.parentId)) children.set(item.parentId, []);
    children.get(item.parentId).push(item.id);
  }

  const removed = new Set([folder.id]);
  for (const id of removed) {
    for (const child of children.get(id) || []) removed.add(child);
  }

  const reparent = video => removed.has(video.folderId) ? {...video, folderId: folder.parentId} : video;
  return {
    ...library,
    folders: library.folders.filter(item => !removed.has(item.id)),
    uploads: library.uploads.map(reparent),
    series: library.series.map(reparent)
  };
}
