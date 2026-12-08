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
