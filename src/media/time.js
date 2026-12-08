export function formatTime(time) {
  const seconds = Math.floor(time);
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}
