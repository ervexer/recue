export const MAX_UPLOAD_FOLDER_DEPTH = 3;

export function folderPath(folders, id) {
  const path = [];
  let folder = folders.find(item => item.id === id);
  while (folder) {
    path.unshift(folder);
    folder = folders.find(item => item.id === folder.parentId);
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

  return {
    folders: library.folders.filter(item => !removed.has(item.id)),
    uploads: library.uploads.map(video => removed.has(video.folderId)
      ? {...video, folderId: folder.parentId}
      : video)
  };
}
