"""FFmpeg processing for uploaded video, audio, and subtitle streams."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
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


def _run(command: list[str], *, timeout: int = 6 * 60 * 60, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(
            command, check=True, capture_output=True, text=True, timeout=timeout,
            encoding="utf-8", errors="replace", cwd=str(cwd) if cwd else None,
        )
    except FileNotFoundError as error:
        raise MediaProcessingError(
            "На сервере не найден FFmpeg/FFprobe. Установите FFmpeg и добавьте ffmpeg и ffprobe в PATH."
        ) from error
    except subprocess.TimeoutExpired as error:
        raise MediaProcessingError("Обработка видео превысила допустимое время.") from error
    except subprocess.CalledProcessError as error:
        details = (error.stderr or "").strip().splitlines()
        message = details[-1] if details else "FFmpeg не смог обработать один из потоков."
        raise MediaProcessingError(message[:500]) from error
    return result


def probe(source: Path) -> dict[str, Any]:
    result = _run([
        _binary("ffprobe"), "-v", "error", "-show_format", "-show_streams",
        "-of", "json", str(source),
    ], timeout=120)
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
        text = "WEBVTT\n\n" + re.sub(
            r"(?m)^(\d{2}:\d{2}:\d{2}),(\d{3,})\s*-->",
            r"\1.\2 -->",
            text,
        )
    out_path.write_text(text + "\n", encoding="utf-8")


def process_upload(upload_dir: Path, upload_id: str, source_name: str) -> dict[str, Any]:
    source = upload_dir / source_name
    info = probe(source)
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

    poster = upload_dir / "poster.jpg"
    poster_seek = min(300.0, max(1.0, duration * 0.4)) if duration else 5.0
    _run([
        _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-ss", str(poster_seek), "-i", str(source),
        "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", str(poster),
    ], timeout=3 * 60)

    extracted: list[dict[str, Any]] = []
    for index, stream in enumerate(supported):
        filename = f"subtitle-{index}.vtt"
        try:
            _run([
                _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-i", str(source),
                "-map", f"0:{stream['index']}", "-c:s", "webvtt", str(upload_dir / filename),
            ], timeout=30 * 60)
            extracted.append({
                "id": f"embedded-{index}", "lang": _language(stream), "label": _label(stream),
                "url": f"/api/uploads/{upload_id}/files/{filename}",
            })
        except MediaProcessingError as error:
            warnings.append(f"Не удалось преобразовать субтитры «{_label(stream)}»: {error}")

    manual: list[dict[str, Any]] = []
    for item in _read_json(upload_dir / "manual-subtitles.json", []):
        manual.append(item)
    manual_languages = {item["lang"] for item in manual}
    extracted = manual + [item for item in extracted if item["lang"] not in manual_languages]

    source_height = int(videos[0].get("height") or 0)
    if source_height <= 0:
        raise MediaProcessingError("Не удалось определить разрешение видеодорожки.")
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

    if audios:
        default_audio = next(
            (index for index, stream in enumerate(audios) if (stream.get("disposition") or {}).get("default")),
            0,
        )
        for index, stream in enumerate(audios):
            maps.extend(["-map", f"0:{stream['index']}"])
            language = _language(stream)
            name = re.sub(r"[^a-zA-Z0-9_-]", "_", _label(stream)).strip("_")[:40] or f"audio{index + 1}"
            rendition = f"a:{index},agroup:audio,language:{language},name:{name}"
            if index == default_audio:
                rendition += ",default:yes"
            var_map.append(rendition)

    playlist = upload_dir / "master.m3u8"
    _run([
        _binary("ffmpeg"), "-nostdin", "-v", "error", "-y", "-i", str(source),
        "-filter_complex", ";".join(filters),
        *maps,
        "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000",
        "-f", "hls", "-hls_time", "6", "-hls_playlist_type", "vod",
        "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", "init_%v.mp4",
        "-hls_segment_filename", str(upload_dir / "segment_%v_%06d.m4s"),
        "-hls_flags", "independent_segments", "-master_pl_name", "master.m3u8",
        "-var_stream_map", " ".join(var_map), str(upload_dir / "stream_%v.m3u8"),
    ], cwd=upload_dir)

    audio_tracks = []
    for index, stream in enumerate(audios):
        audio_tracks.append({
            "id": f"audio-{index}", "index": index, "lang": _language(stream),
            "label": _label(stream),
            "default": index == default_audio,
        })
    return {
        "status": "ready",
        "hls": f"/api/uploads/{upload_id}/files/{playlist.name}",
        "poster": f"/api/uploads/{upload_id}/files/{poster.name}",
        "audio": audio_tracks,
        "subtitles": extracted,
        "warnings": warnings,
        "duration": duration or None,
    }
