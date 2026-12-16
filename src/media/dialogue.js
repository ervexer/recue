// Capturing the separator keeps words at odd indexes and punctuation between them.
const wordSeparator = /([\p{L}\p{N}]+(?:[’'-][\p{L}\p{N}]+)*)/u;

export function captionParts(text) {
  return text.split(wordSeparator);
}

export function selectedPhrase(parts, start, end) {
  return parts.slice(Math.min(start, end), Math.max(start, end) + 1).join("").replace(/\s+/g, " ");
}

// Keep a little of the scene's register, without sending a transcript.
// A trailing fragment gets priority over the previous speaker's line.
export function dialogueHints(cues, cue, readText) {
  if (!cue || !cues?.length) return {};
  const index = Array.prototype.indexOf.call(cues, cue);
  if (index < 0) return {};
  const line = readText(cue).trim();
  const previous = cues[index - 1];
  const next = cues[index + 1];
  const near = (a, b) => a && b && Math.abs(b.startTime - a.endTime) <= 2;
  const text = item => readText(item).replace(/\s+/g, " ").trim();
  const hints = {};
  let budget = 96;
  if (near(cue, next) && (/(?:…|\.{3})$/.test(line) || !/[.!?]["'”’]?$/.test(line))) {
    const continuation = text(next);
    if (continuation && continuation !== text(cue) && !/^[-–—]/.test(continuation)) {
      const after = continuation.length <= 64 ? continuation : continuation.slice(0, 64).replace(/\s*\S*$/, "");
      if (after) {
        hints.after = after;
        budget -= after.length;
      }
    }
  }
  if (near(previous, cue)) {
    const prior = text(previous);
    const limit = Math.min(72, budget);
    const before = prior.length <= limit ? prior : prior.slice(-limit).replace(/^\S*\s*/, "");
    if (before && prior !== text(cue)) hints.before = before;
  }
  return hints;
}
