"""YouTube URL parsing, metadata lookup, and caption extraction to WebVTT."""
from __future__ import annotations

import html
import json
import re
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from .processing import LANGUAGE_NAMES, LANGUAGES, MediaProcessingError

YOUTUBE_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{11}$")
YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "www.youtu.be",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
}
INNERTUBE_URL = "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"
INNERTUBE_USER_AGENT = "com.google.android.youtube/20.10.38 (Linux; U; Android 14)"
WEB_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
MAX_YOUTUBE_TRACKS = 6


def extract_youtube_id(raw_url: str) -> str | None:
    """Return the 11-character YouTube video ID if raw_url is a YouTube link."""
    url = raw_url.strip()
    if not url:
        return None
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if host not in YOUTUBE_HOSTS:
        return None
    candidate: str | None = None
    if host in {"youtu.be", "www.youtu.be"}:
        parts = [part for part in parsed.path.split("/") if part]
        candidate = parts[0] if parts else None
    else:
        query = urllib.parse.parse_qs(parsed.query)
        if query.get("v"):
            candidate = query["v"][0]
        else:
            parts = [part for part in parsed.path.split("/") if part]
            if len(parts) >= 2 and parts[0] in {"embed", "shorts", "live", "v"}:
                candidate = parts[1]
    if candidate and YOUTUBE_ID_PATTERN.fullmatch(candidate):
        return candidate
    return None


def _normalize_lang(code: str | None) -> str:
    raw = str(code or "und").lower().replace("_", "-")
    base = raw.split("-", 1)[0]
    return LANGUAGES.get(raw, LANGUAGES.get(base, base if re.fullmatch(r"[a-z]{2,3}", base) else "und"))


def _track_label(track: dict[str, Any], lang: str) -> str:
    name_obj = track.get("name") or {}
    label = ""
    if isinstance(name_obj, dict):
        if name_obj.get("simpleText"):
            label = str(name_obj["simpleText"]).strip()
        elif isinstance(name_obj.get("runs"), list):
            label = "".join(str(run.get("text") or "") for run in name_obj["runs"]).strip()
    if not label:
        label = LANGUAGE_NAMES.get(lang, lang.upper() if lang != "und" else "Subtitles")
    if track.get("kind") == "asr" and "auto" not in label.lower():
        label += " (auto)"
    return label[:120]


def _format_vtt_time(seconds: float) -> str:
    total_ms = max(0, int(round(seconds * 1000)))
    hours, rem = divmod(total_ms, 3_600_000)
    minutes, rem = divmod(rem, 60_000)
    secs, ms = divmod(rem, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}.{ms:03d}"


def _xml_captions_to_vtt(xml_text: str) -> str | None:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return None
    cues: list[tuple[float, float, str]] = []

    # Format 3: <timedtext format="3"><body><p t="ms" d="ms">...</p></body></timedtext>
    for elem in root.findall(".//p"):
        t_attr = elem.attrib.get("t")
        if t_attr is None:
            continue
        try:
            start = int(t_attr) / 1000.0
            dur = int(elem.attrib.get("d", "2500")) / 1000.0
        except ValueError:
            continue
        text = html.unescape("".join(elem.itertext())).replace("\r\n", "\n").strip()
        text = re.sub(r"[ \t]+\n", "\n", text)
        text = re.sub(r"\n{2,}", "\n", text)
        if text:
            cues.append((start, max(start + 0.1, start + dur), text))

    # Format 1 fallback: <transcript><text start="s" dur="s">...</text></transcript>
    if not cues:
        for elem in root.findall(".//text"):
            s_attr = elem.attrib.get("start")
            if s_attr is None:
                continue
            try:
                start = float(s_attr)
                dur = float(elem.attrib.get("dur", "2.5"))
            except ValueError:
                continue
            text = html.unescape("".join(elem.itertext())).replace("\r\n", "\n").strip()
            if text:
                cues.append((start, max(start + 0.1, start + dur), text))

    if not cues:
        return None

    lines = ["WEBVTT", ""]
    for start, end, text in cues:
        lines.append(f"{_format_vtt_time(start)} --> {_format_vtt_time(end)}")
        lines.append(text)
        lines.append("")
    return "\n".join(lines)


def _fetch_caption_vtt(base_url: str) -> str | None:
    parsed = urllib.parse.urlparse(base_url)
    params = urllib.parse.parse_qs(parsed.query, keep_blank_values=True)
    params["fmt"] = ["vtt"]
    vtt_url = urllib.parse.urlunparse(parsed._replace(query=urllib.parse.urlencode(params, doseq=True)))

    for candidate_url in (vtt_url, base_url):
        try:
            request = urllib.request.Request(candidate_url, headers={"User-Agent": WEB_USER_AGENT})
            with urllib.request.urlopen(request, timeout=12) as response:
                raw = response.read().decode("utf-8", errors="replace").lstrip("\ufeff").strip()
        except Exception:
            continue
        if not raw:
            continue
        if raw.startswith("WEBVTT"):
            return raw + "\n"
        converted = _xml_captions_to_vtt(raw)
        if converted:
            return converted
    return None


def _fetch_innertube_player(video_id: str) -> dict[str, Any]:
    payload = json.dumps({
        "videoId": video_id,
        "context": {
            "client": {
                "clientName": "ANDROID",
                "clientVersion": "20.10.38",
                "hl": "en",
            }
        },
    }).encode("utf-8")
    request = urllib.request.Request(
        INNERTUBE_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "User-Agent": INNERTUBE_USER_AGENT,
        },
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.loads(response.read().decode("utf-8", errors="replace"))


def _fetch_oembed_title(video_id: str) -> str | None:
    url = "https://www.youtube.com/oembed?" + urllib.parse.urlencode({
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "format": "json",
    })
    try:
        request = urllib.request.Request(url, headers={"User-Agent": WEB_USER_AGENT})
        with urllib.request.urlopen(request, timeout=10) as response:
            data = json.loads(response.read().decode("utf-8", errors="replace"))
        title = str(data.get("title") or "").strip()
        return title or None
    except Exception:
        return None


def _select_caption_tracks(raw_tracks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # Prefer manual tracks over ASR, and prioritize English and Russian first.
    def priority(track: dict[str, Any]) -> tuple[int, int, str]:
        lang = _normalize_lang(track.get("languageCode"))
        is_asr = 1 if track.get("kind") == "asr" else 0
        lang_rank = 0 if lang == "en" else 1 if lang == "ru" else 2
        return (lang_rank, is_asr, lang)

    selected: list[dict[str, Any]] = []
    seen_langs: set[str] = set()
    for track in sorted(raw_tracks, key=priority):
        if not track.get("baseUrl"):
            continue
        lang = _normalize_lang(track.get("languageCode"))
        if lang in seen_langs:
            continue
        seen_langs.add(lang)
        selected.append(track)
        if len(selected) >= MAX_YOUTUBE_TRACKS:
            break
    return selected


def import_youtube_video(
    upload_dir: Path,
    upload_id: str,
    video_id: str,
    requested_title: str = "",
    manual_tracks: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Fetch YouTube video details and download available caption tracks as WebVTT."""
    manual = list(manual_tracks or [])
    manual_langs = {item["lang"] for item in manual}
    warnings: list[str] = []
    title = requested_title.strip()
    duration: float | None = None
    raw_tracks: list[dict[str, Any]] = []

    try:
        player = _fetch_innertube_player(video_id)
        playability = (player.get("playabilityStatus") or {}).get("status")
        if playability == "ERROR":
            reason = (player.get("playabilityStatus") or {}).get("reason") or "Видео на YouTube недоступно."
            raise MediaProcessingError(str(reason)[:300])
        details = player.get("videoDetails") or {}
        if not title:
            title = str(details.get("title") or "").strip()
        try:
            length_sec = float(details.get("lengthSeconds") or 0)
            if length_sec > 0:
                duration = length_sec
        except (TypeError, ValueError):
            pass
        raw_tracks = (
            (player.get("captions") or {})
            .get("playerCaptionsTracklistRenderer", {})
            .get("captionTracks")
            or []
        )
    except MediaProcessingError:
        raise
    except Exception:
        warnings.append("Не удалось получить список субтитров с YouTube; видео доступно без встроенных субтитров.")

    if not title:
        title = _fetch_oembed_title(video_id) or f"YouTube ({video_id})"

    extracted: list[dict[str, Any]] = []
    for index, track in enumerate(_select_caption_tracks(raw_tracks)):
        lang = _normalize_lang(track.get("languageCode"))
        if lang in manual_langs:
            continue
        vtt_content = _fetch_caption_vtt(str(track["baseUrl"]))
        if not vtt_content:
            continue
        filename = f"youtube-{index}.vtt"
        (upload_dir / filename).write_text(vtt_content, encoding="utf-8")
        extracted.append({
            "id": f"yt-{index}-{lang}",
            "lang": lang,
            "label": _track_label(track, lang),
            "url": f"/api/uploads/{upload_id}/files/{filename}",
        })

    subtitles = manual + extracted
    if not subtitles and not warnings:
        warnings.append("У этого видео на YouTube нет доступных субтитров. Вы можете загрузить свои файлы SRT/VTT.")

    return {
        "title": title[:255],
        "youtube_id": video_id,
        "source_type": "youtube",
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "hls": None,
        "poster": f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        "audio": [],
        "subtitles": subtitles,
        "warnings": warnings,
        "duration": duration,
        "status": "ready",
        "processing_stage": "ready",
        "processing_progress": 100,
    }
