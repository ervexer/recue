"""FFmpeg processing for uploaded video, audio, and subtitle streams."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from dotenv import load_dotenv

from ..database import BACKEND_DIR

load_dotenv(BACKEND_DIR.parent / ".env", interpolate=False)
MEDIA_ROOT = Path(os.getenv("RECUE_MEDIA_DIR", BACKEND_DIR.parent / "var" / "media")).resolve()
MAX_UPLOAD_BYTES = int(os.getenv("RECUE_MAX_UPLOAD_BYTES", str(5 * 1024**3)))
MAX_SUBTITLE_BYTES = 20 * 1024**2
MAX_DURATION_SECONDS = 12 * 60 * 60
SUPPORTED_TEXT_SUBTITLES = {
    "ass", "ssa", "subrip", "srt", "webvtt", "text", "mov_text", "microdvd",
}
LANGUAGES = {
    "eng": "en", "english": "en", "rus": "ru", "russian": "ru",
    "fra": "fr", "fre": "fr", "french": "fr", "deu": "de", "ger": "de",
    "spa": "es", "ita": "it", "por": "pt", "zho": "zh", "chi": "zh",
    "jpn": "ja", "kor": "ko", "ara": "ar", "und": "und",
}
LANGUAGE_NAMES = {
    "en": "English", "ru": "Russian", "fr": "French", "de": "German",
    "es": "Spanish", "it": "Italian", "pt": "Portuguese", "zh": "Chinese",
    "ja": "Japanese", "ko": "Korean", "ar": "Arabic", "und": "Unknown language",
}
VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


class MediaProcessingError(Exception):
    pass


class MediaProcessingCancelled(MediaProcessingError):
    pass


def _binary(name: str) -> str:
    found = shutil.which(name)
    if not found and os.name == "nt":
        local = Path(os.getenv("LOCALAPPDATA", ""))
        candidates = sorted(local.glob(f"Microsoft/WinGet/Packages/Gyan.FFmpeg.Shared_*/ffmpeg-*-full_build-shared/bin/{name}.exe"),
                            key=lambda path: path.stat().st_mtime, reverse=True)
        found = str(candidates[0]) if candidates else None
    if not found:
        raise MediaProcessingError(
            "На сервере не найден FFmpeg/FFprobe. Установите FFmpeg и добавьте ffmpeg и ffprobe в PATH."
        )
    return found


def _terminate_process(process: subprocess.Popen[str]) -> None:
    if process.poll() is not None:
        return
    try:
        process.terminate()
        process.wait(timeout=5)
    except Exception:
        try:
            process.kill()
            process.wait(timeout=5)
        except Exception:
            pass


def _run(
    command: list[str],
    *,
    timeout: int = 6 * 60 * 60,
    cwd: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> subprocess.CompletedProcess[str]:
    if cancel_event and cancel_event.is_set():
        raise MediaProcessingCancelled("Обработка видео отменена.")
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(cwd) if cwd else None,
        )
    except FileNotFoundError as error:
        raise MediaProcessingError(
            "На сервере не найден FFmpeg/FFprobe. Установите FFmpeg и добавьте ffmpeg и ffprobe в PATH."
        ) from error

    stdout_chunks: list[str] = []
    stderr_chunks: list[str] = []

    def _drain(stream, bucket: list[str]) -> None:
        if stream is None:
            return
        try:
            bucket.append(stream.read())
        finally:
            stream.close()

    out_thread = threading.Thread(target=_drain, args=(process.stdout, stdout_chunks), daemon=True)
    err_thread = threading.Thread(target=_drain, args=(process.stderr, stderr_chunks), daemon=True)
    out_thread.start()
    err_thread.start()

    deadline = time.monotonic() + timeout
    while process.poll() is None:
        if cancel_event and cancel_event.is_set():
            _terminate_process(process)
            out_thread.join(timeout=2)
            err_thread.join(timeout=2)
            raise MediaProcessingCancelled("Обработка видео отменена.")
        if time.monotonic() > deadline:
            _terminate_process(process)
            out_thread.join(timeout=2)
            err_thread.join(timeout=2)
            raise MediaProcessingError("Обработка видео превысила допустимое время.")
        time.sleep(0.15)

    out_thread.join(timeout=5)
    err_thread.join(timeout=5)
    stdout = "".join(stdout_chunks)
    stderr = "".join(stderr_chunks)
    if process.returncode != 0:
        details = stderr.strip().splitlines()
        message = details[-1] if details else "FFmpeg не смог обработать один из потоков."
        raise MediaProcessingError(message[:500])
    return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)


def _parse_out_time_seconds(key: str, value: str) -> float | None:
    try:
        if key in ("out_time_us", "out_time_ms"):
            raw = int(value)
            if raw < 0:
                return None
            return raw / 1_000_000.0
        if key == "out_time":
            parts = value.strip().split(":")
            if len(parts) == 3:
                return int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
    except ValueError:
        return None
    return None


def _run_ffmpeg_with_progress(
    command: list[str],
    *,
    duration: float,
    on_fraction: Callable[[float], None] | None = None,
    timeout: int = 6 * 60 * 60,
    cwd: Path | None = None,
    cancel_event: threading.Event | None = None,
) -> None:
    if cancel_event and cancel_event.is_set():
        raise MediaProcessingCancelled("Обработка видео отменена.")
    try:
        process = subprocess.Popen(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(cwd) if cwd else None,
        )
    except FileNotFoundError as error:
        raise MediaProcessingError(
            "На сервере не найден FFmpeg/FFprobe. Установите FFmpeg и добавьте ffmpeg и ffprobe в PATH."
        ) from error

    stderr_chunks: list[str] = []

    def _drain_err() -> None:
        if process.stderr is None:
            return
        try:
            stderr_chunks.append(process.stderr.read())
        finally:
            process.stderr.close()

    def _read_progress() -> None:
        if process.stdout is None:
            return
        last_reported = -1.0
        try:
            for line in process.stdout:
                if cancel_event and cancel_event.is_set():
                    break
                if "=" not in line:
                    continue
                key, value = line.strip().split("=", 1)
                if key == "progress" and value == "end":
                    if on_fraction:
                        on_fraction(1.0)
                    continue
                if duration > 0 and key in ("out_time_us", "out_time_ms", "out_time"):
                    seconds = _parse_out_time_seconds(key, value)
                    if seconds is not None:
                        fraction = max(0.0, min(1.0, seconds / duration))
                        if on_fraction and (fraction - last_reported >= 0.01 or fraction >= 1.0):
                            last_reported = fraction
                            on_fraction(fraction)
        finally:
            process.stdout.close()

    out_thread = threading.Thread(target=_read_progress, daemon=True)
    err_thread = threading.Thread(target=_drain_err, daemon=True)
    out_thread.start()
    err_thread.start()

    deadline = time.monotonic() + timeout
    while process.poll() is None:
        if cancel_event and cancel_event.is_set():
            _terminate_process(process)
            out_thread.join(timeout=2)
            err_thread.join(timeout=2)
            raise MediaProcessingCancelled("Обработка видео отменена.")
        if time.monotonic() > deadline:
            _terminate_process(process)
            out_thread.join(timeout=2)
            err_thread.join(timeout=2)
            raise MediaProcessingError("Обработка видео превысила допустимое время.")
        time.sleep(0.2)

    out_thread.join(timeout=5)
    err_thread.join(timeout=5)
    if process.returncode != 0:
        details = "".join(stderr_chunks).strip().splitlines()
        message = details[-1] if details else "FFmpeg не смог обработать один из потоков."
        raise MediaProcessingError(message[:500])


def probe(source: Path, *, cancel_event: threading.Event | None = None) -> dict[str, Any]:
    result = _run([
        _binary("ffprobe"), "-v", "error", "-show_format", "-show_streams",
        "-of", "json", str(source),
    ], timeout=120, cancel_event=cancel_event)
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise MediaProcessingError("FFprobe вернул некорректные данные о видео.") from error


def _language(stream: dict[str, Any]) -> str:
    tags = stream.get("tags") or {}
    raw = str(tags.get("language") or "und").lower().replace("_", "-")
    base = raw.split("-", 1)[0]
    return LANGUAGES.get(raw, LANGUAGES.get(base, base if re.fullmatch(r"[a-z]{2,3}", base) else "und"))


def _label(stream: dict[str, Any]) -> str:
    tags = stream.get("tags") or {}
    title = str(tags.get("title") or "").strip()
    if title:
        return title[:120]
    language = _language(stream)
    return LANGUAGE_NAMES.get(language, language.upper() if language != "und" else "Unknown language")


def normalize_sidecar(content: bytes, name: str, out_path: Path) -> None:
    if len(content) > MAX_SUBTITLE_BYTES:
        raise MediaProcessingError("Файл субтитров слишком большой (лимит 20 МБ).")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise MediaProcessingError("Субтитры должны быть в UTF-8. Сохраните файл в UTF-8 и попробуйте снова.") from error
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        raise MediaProcessingError("Выбран пустой файл субтитров.")
    if not text.startswith("WEBVTT"):
        # SRT uses decimal commas in both timestamps. Leave cue text untouched.
        text = "WEBVTT\n\n" + re.sub(
            r"(?m)^(\d{2,}:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d{2,}:\d{2}:\d{2})[,.](\d{3})",
            r"\1.\2 --> \3.\4",
            text,
        )
    out_path.write_text(text + "\n", encoding="utf-8")


def process_upload(
    upload_dir: Path,
    upload_id: str,
    source_name: str,
    *,
    on_progress: Callable[[str, int], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    def _report(stage: str, percent: int) -> None:
        if on_progress:
            on_progress(stage, max(0, min(100, int(percent))))

    source = upload_dir / source_name
    _report("probing", 2)
    info = probe(source, cancel_event=cancel_event)
    streams = info.get("streams", [])
    videos = [
        stream for stream in streams
        if stream.get("codec_type") == "video"
        and not (stream.get("disposition") or {}).get("attached_pic")
    ]
    if not videos:
        raise MediaProcessingError("В файле не найдена видеодорожка.")
    audios = [stream for stream in streams if stream.get("codec_type") == "audio"]
    subtitles = [stream for stream in streams if stream.get("codec_type") == "subtitle"]
    duration = float((info.get("format") or {}).get("duration") or videos[0].get("duration") or 0)
    if duration > MAX_DURATION_SECONDS:
        raise MediaProcessingError("Видео длиннее допустимого лимита в 12 часов.")

    supported = [stream for stream in subtitles if stream.get("codec_name") in SUPPORTED_TEXT_SUBTITLES]
    warnings = [
        f"Дорожка субтитров «{_label(stream)}» — графическая или неподдерживаемая; извлечь её как текст нельзя."
        for stream in subtitles if stream not in supported
    ]

    _report("poster", 5)
    poster = upload_dir / "poster.jpg"
    poster_seek = min(300.0, max(1.0, duration * 0.4)) if duration else 5.0
    _run([
        _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-ss", str(poster_seek), "-i", str(source),
        "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", str(poster),
    ], timeout=3 * 60, cancel_event=cancel_event)

    extracted: list[dict[str, Any]] = []
    if supported:
        _report("subtitles", 8)
    for index, stream in enumerate(supported):
        filename = f"subtitle-{index}.vtt"
        try:
            _run([
                _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-i", str(source),
                "-map", f"0:{stream['index']}", "-c:s", "webvtt", str(upload_dir / filename),
            ], timeout=30 * 60, cancel_event=cancel_event)
            extracted.append({
                "id": f"embedded-{index}", "lang": _language(stream), "label": _label(stream),
                "url": f"/api/uploads/{upload_id}/files/{filename}",
            })
        except MediaProcessingCancelled:
            raise
        except MediaProcessingError as error:
            warnings.append(f"Не удалось преобразовать субтитры «{_label(stream)}»: {error}")
        _report("subtitles", 8 + int(7 * (index + 1) / len(supported)))

    manual: list[dict[str, Any]] = []
    for item in _read_json(upload_dir / "manual-subtitles.json", []):
        manual.append(item)
    manual_languages = {item["lang"] for item in manual}
    extracted = manual + [item for item in extracted if item["lang"] not in manual_languages]

    source_height = int(videos[0].get("height") or 0)
    if source_height <= 0:
        raise MediaProcessingError("Не удалось определить разрешение видеодорожки.")
    source_height += source_height % 2  # yuv420p requires even dimensions.
    target_heights = [height for height in (2160, 1440, 1080, 720, 480, 360) if height < source_height]
    target_heights.append(source_height)
    target_heights = sorted(set(target_heights), reverse=True)

    maps: list[str] = []
    filters: list[str] = []
    var_map: list[str] = []
    for index, height in enumerate(target_heights):
        filters.append(f"[0:{videos[0]['index']}]scale=-2:{height}:flags=lanczos,setsar=1[v{index}]")
        maps.extend(["-map", f"[v{index}]"])
        variant = f"v:{index}"
        if audios:
            variant += ",agroup:audio"
        variant += f",name:{height}p"
        var_map.append(variant)

    default_audio = 0
    if audios:
        default_audio = next(
            (index for index, stream in enumerate(audios) if (stream.get("disposition") or {}).get("default")),
            0,
        )
        for index, stream in enumerate(audios):
            maps.extend(["-map", f"0:{stream['index']}"])
            language = _language(stream)
            name = re.sub(r"[^a-zA-Z0-9_-]", "_", _label(stream)).strip("_")[:40] or f"audio{index + 1}"
            rendition = f"a:{index},agroup:audio,language:{language},name:a{index}_{name}"
            if index == default_audio:
                rendition += ",default:yes"
            var_map.append(rendition)

    _report("transcoding", 15)
    playlist = upload_dir / "master.m3u8"
    # FFmpeg can leave %v unexpanded for a single rendition.
    init_name = "init_%v.mp4" if len(var_map) > 1 else "init.mp4"
    _run_ffmpeg_with_progress([
        _binary("ffmpeg"), "-nostdin", "-v", "error", "-nostats", "-progress", "pipe:1",
        "-y", "-i", str(source),
        "-filter_complex", ";".join(filters),
        *maps,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000",
        "-force_key_frames", "expr:gte(t,n_forced*6)",
        "-f", "hls", "-hls_time", "6", "-hls_playlist_type", "vod",
        "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", init_name,
        "-hls_segment_filename", str(upload_dir / "segment_%v_%06d.m4s"),
        "-hls_flags", "independent_segments", "-master_pl_name", "master.m3u8",
        "-var_stream_map", " ".join(var_map), str(upload_dir / "stream_%v.m3u8"),
    ], duration=duration, on_fraction=lambda fraction: _report("transcoding", 15 + int(84 * fraction)),
        cwd=upload_dir, cancel_event=cancel_event)

    _report("finalizing", 99)
    audio_tracks = []
    for index, stream in enumerate(audios):
        audio_tracks.append({
            "id": f"audio-{index}", "index": index, "lang": _language(stream),
            "label": _label(stream),
            "default": index == default_audio,
        })
    return {
        "status": "ready",
        "processing_stage": "ready",
        "processing_progress": 100,
        "hls": f"/api/uploads/{upload_id}/files/{playlist.name}",
        "poster": f"/api/uploads/{upload_id}/files/{poster.name}",
        "audio": audio_tracks,
        "subtitles": extracted,
        "warnings": warnings,
        "duration": duration or None,
    }
