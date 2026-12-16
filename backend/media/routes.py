"""Authenticated video upload, processing status, playback, and deletion endpoints."""
from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from psycopg.types.json import Jsonb
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from ..auth import account_for, authenticated_profile, browser_id, private_session, same_origin, valid_dev_session
from .processing import (
    MAX_SUBTITLE_BYTES, MAX_UPLOAD_BYTES, MEDIA_ROOT, VIDEO_EXTENSIONS,
    MediaProcessingCancelled, MediaProcessingError, normalize_sidecar, process_upload,
)
from .folders import Folder, Placement, add_folder, delete_folder, list_folders, list_series, require_folder, set_placement
from .youtube import extract_youtube_id, import_youtube_video

router = APIRouter(prefix="/api/uploads", tags=["uploads"])
catalog_media_router = APIRouter(prefix="/api/catalog", tags=["catalog media"])
PrivateSession = Annotated[bytes, Depends(private_session)]
BrowserKey = Annotated[UUID, Depends(browser_id)]
UPLOAD_ID = re.compile(r"^[0-9a-f]{32}$")
SIDECAR_TYPES = {".srt", ".vtt"}
CHUNK_BYTES = 8 * 1024 * 1024
_LOCKS_GUARD = threading.Lock()
_UPLOAD_LOCKS: dict[str, threading.Lock] = {}
_JOBS_LOCK = threading.Lock()
_WORKERS = max(1, int(os.getenv("RECUE_MEDIA_WORKERS", "1")))
_ACTIVE_JOBS: dict[str, tuple[threading.Thread, threading.Event]] = {}
_WAITING: dict[str, object] = {}
logger = logging.getLogger(__name__)


def _upload_lock(upload_id: str) -> threading.Lock:
    with _LOCKS_GUARD:
        lock = _UPLOAD_LOCKS.get(upload_id)
        if lock is None:
            lock = threading.Lock()
            _UPLOAD_LOCKS[upload_id] = lock
        return lock


def _manifest_path(upload_id: str) -> Path:
    if not UPLOAD_ID.fullmatch(upload_id):
        raise HTTPException(404, "Video not found")
    return MEDIA_ROOT / upload_id / "meta.json"


def _read_manifest_raw(path: Path) -> dict | None:
    for attempt in range(5):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except PermissionError:
            if attempt == 4:
                return None
            time.sleep(0.02 * (attempt + 1))
        except (OSError, json.JSONDecodeError):
            return None
    return None


def _read_manifest(upload_id: str) -> dict:
    path = _manifest_path(upload_id)
    with _upload_lock(upload_id):
        manifest = _read_manifest_raw(path)
    if manifest is None:
        raise HTTPException(404, "Video not found")
    return manifest


def _write_manifest_unlocked(upload_dir: Path, manifest: dict) -> None:
    path = upload_dir / "meta.json"
    temporary = upload_dir / f"meta.{threading.get_ident()}.tmp"
    temporary.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    for attempt in range(5):
        try:
            temporary.replace(path)
            return
        except PermissionError:
            if attempt == 4:
                temporary.unlink(missing_ok=True)
                raise
            time.sleep(0.02 * (attempt + 1))


def _write_manifest(upload_dir: Path, manifest: dict) -> None:
    with _upload_lock(upload_dir.name):
        _write_manifest_unlocked(upload_dir, manifest)


def _owner(request: Request, key: UUID, token: bytes) -> tuple[str, int | None]:
    database = request.app.state.database
    if database is None:
        if valid_dev_session(request, token):
            return "dev:" + token.hex(), None
        raise HTTPException(503, "Подключите базу данных для загрузки видео.")
    with database.connection() as connection:
        profile = authenticated_profile(connection, request, key, token)
        user_id = int(profile["user_id"])
    return str(user_id), user_id


def _require_catalog_admin(request: Request, token: bytes) -> None:
    database = request.app.state.database
    if database is None:
        raise HTTPException(503, "Catalog database unavailable")
    if valid_dev_session(request, token):
        return
    with database.connection() as connection:
        account = account_for(connection, token)
    if not account or account.get("role") != "admin":
        raise HTTPException(403, "Administrator access required")


def _owned_manifest(upload_id: str, owner_key: str) -> tuple[Path, dict]:
    manifest = _read_manifest(upload_id)
    if manifest.get("owner_key") != owner_key:
        raise HTTPException(404, "Video not found")
    return MEDIA_ROOT / upload_id, manifest


def _media_owner(request: Request, token: bytes) -> tuple[str | None, bool]:
    database = request.app.state.database
    if database is None:
        if not valid_dev_session(request, token):
            raise HTTPException(401, "Sign in required")
        return "dev:" + token.hex(), False
    if valid_dev_session(request, token):
        return None, True
    with database.connection() as connection:
        account = account_for(connection, token)
    if account is None:
        raise HTTPException(401, "Sign in required")
    return str(account["user_id"]), False


def _public_manifest(manifest: dict) -> dict:
    return {
        key: manifest[key] for key in (
            "id", "title", "status", "url", "hls", "poster", "audio", "subtitles", "warnings", "duration",
            "wordSourceId", "error", "uploaded_bytes", "total_bytes", "source_name", "original_filename",
            "processing_progress", "processing_stage", "created_at", "catalog_slug", "youtube_id", "source_type",
        ) if key in manifest
    }


def _save_manual_tracks(upload_dir: Path, upload_id: str, en: UploadFile | None, ru: UploadFile | None) -> list[dict]:
    tracks = []
    for language, sidecar in (("en", en), ("ru", ru)):
        if not sidecar or not sidecar.filename:
            continue
        ext = Path(sidecar.filename).suffix.lower()
        if ext not in SIDECAR_TYPES:
            raise HTTPException(415, "Файл субтитров должен иметь формат SRT или VTT.")
        content = sidecar.file.read(MAX_SUBTITLE_BYTES + 1)
        filename = f"manual-{language}.vtt"
        try:
            normalize_sidecar(content, sidecar.filename, upload_dir / filename)
        except MediaProcessingError as error:
            raise HTTPException(422, str(error)) from error
        tracks.append({
            "id": f"file-{language}", "lang": language,
            "label": ("English" if language == "en" else "Russian") + " (file)",
            "url": f"/api/uploads/{upload_id}/files/{filename}",
        })
        sidecar.file.close()
    (upload_dir / "manual-subtitles.json").write_text(json.dumps(tracks, ensure_ascii=False), encoding="utf-8")
    return tracks


def _set_database_status(database, manifest: dict, status: str, duration: float | None = None) -> None:
    video_id = manifest.get("database_id")
    if not database or video_id is None:
        return
    file_url = "/api/uploads/" + manifest["id"] + "/files/master.m3u8" if status == "ready" else None
    with database.connection() as connection:
        connection.execute(
            "UPDATE videos SET processing_status = %s, duration_ms = %s, file_url = %s WHERE id = %s AND owner_id = %s AND source_key = %s",
            (status, round(duration * 1000) if duration else None, file_url, video_id, int(manifest["owner_key"]), manifest["id"]),
        )


def _process_in_background(upload_id: str, database, cancel_event: threading.Event) -> None:
    upload_dir = MEDIA_ROOT / upload_id
    manifest: dict | None = None
    last_write = 0.0
    last_state: tuple[str, int] | None = None

    def _update_progress(stage: str, percent: int) -> None:
        nonlocal last_write, last_state
        if cancel_event.is_set() or manifest is None:
            return
        now = time.monotonic()
        state = (stage, percent)
        if state == last_state:
            return
        if last_state is not None and stage == last_state[0] and percent < 100 and (now - last_write) < 0.75:
            return
        last_write = now
        last_state = state
        manifest["processing_stage"] = stage
        manifest["processing_progress"] = percent
        try:
            _write_manifest(upload_dir, manifest)
        except OSError:
            pass

    try:
        with _upload_lock(upload_id):
            manifest = _read_manifest_raw(upload_dir / "meta.json")
        if manifest is None or manifest.get("status") != "processing" or cancel_event.is_set():
            return
        result = process_upload(
            upload_dir,
            upload_id,
            manifest["source_name"],
            on_progress=_update_progress,
            cancel_event=cancel_event,
        )
        if cancel_event.is_set():
            return
        manifest.update(result)
        manifest.pop("error", None)
    except MediaProcessingCancelled:
        return
    except Exception as error:
        if manifest is None or cancel_event.is_set():
            return
        manifest.update(status="failed", error=str(error)[:500])

    if cancel_event.is_set() or not upload_dir.exists():
        return
    try:
        _write_manifest(upload_dir, manifest)
    except OSError:
        return
    try:
        _set_database_status(database, manifest, manifest["status"], manifest.get("duration"))
    except Exception:
        logger.exception("Could not update video processing status for %s", upload_id)


def _run_job(upload_id: str, database, cancel_event: threading.Event) -> None:
    try:
        _process_in_background(upload_id, database, cancel_event)
    finally:
        # Keep the slot until the final manifest and database status have been written.
        with _JOBS_LOCK:
            _ACTIVE_JOBS.pop(upload_id, None)
            _dispatch_locked()


def _dispatch_locked() -> None:
    while _WAITING and len(_ACTIVE_JOBS) < _WORKERS:
        upload_id = next(iter(_WAITING))
        database = _WAITING.pop(upload_id)
        cancel_event = threading.Event()
        worker = threading.Thread(
            target=_run_job, args=(upload_id, database, cancel_event),
            name=f"recue-media-{upload_id[:8]}", daemon=True,
        )
        _ACTIVE_JOBS[upload_id] = (worker, cancel_event)
        worker.start()


def _start_background_processing(upload_id: str, database) -> None:
    with _JOBS_LOCK:
        if upload_id not in _ACTIVE_JOBS:
            _WAITING[upload_id] = database
            _dispatch_locked()


def _cancel_background_processing(upload_id: str) -> None:
    with _JOBS_LOCK:
        _WAITING.pop(upload_id, None)
        entry = _ACTIVE_JOBS.get(upload_id)
    if entry:
        worker, cancel_event = entry
        cancel_event.set()
        worker.join(timeout=8.0)


def _ensure_processing_running(upload_id: str, directory: Path, manifest: dict, database) -> None:
    if manifest.get("status") == "uploading":
        # A restart can occur after appending the last bytes but before updating meta.json.
        with _upload_lock(upload_id):
            current = _read_manifest_raw(directory / "meta.json")
            if current is None:
                return
            manifest.update(current)
            if current.get("status") == "uploading":
                source = directory / current["source_name"]
                size = source.stat().st_size if source.is_file() else 0
                manifest["uploaded_bytes"] = size
                if size and size == current.get("total_bytes"):
                    manifest.update(status="processing", processing_stage="queued", processing_progress=0)
                    _write_manifest_unlocked(directory, manifest)
    if manifest.get("status") == "processing":
        _start_background_processing(upload_id, database)


def _media_response(path: Path) -> Response:
    # Old single-rendition packages may reference a literal percent sign in the init file.
    if path.suffix == ".m3u8" and (path.parent / "init_%v.mp4").is_file():
        return Response(path.read_bytes().replace(b"init_%v.mp4", b"init_%25v.mp4"),
                        media_type="application/vnd.apple.mpegurl", headers={"Cache-Control": "private, no-cache"})
    types = {
        ".m3u8": "application/vnd.apple.mpegurl",
        ".m4s": "video/iso.segment",
        ".mp4": "video/mp4",
        ".vtt": "text/vtt; charset=utf-8",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".ts": "video/mp2t",
    }
    return FileResponse(path, media_type=types.get(path.suffix.lower()), headers={"Cache-Control": "private, max-age=3600"})


@catalog_media_router.get("/{slug}/media/{upload_id}/{asset:path}")
def public_catalog_file(slug: str, upload_id: str, asset: str, request: Request):
    database = request.app.state.database
    if database is None:
        raise HTTPException(503, "Catalog database unavailable")
    if not UPLOAD_ID.fullmatch(upload_id):
        raise HTTPException(404, "Catalog video not found")
    prefix = f"/api/catalog/{slug}/media/{upload_id}/"
    with database.connection() as connection:
        row = connection.execute("""
            SELECT v.file_url FROM videos v JOIN catalog_entries c ON c.video_id = v.id
            WHERE v.source_key = %s AND v.owner_id IS NULL AND v.processing_status = 'ready'
              AND c.publication_status = 'published'
        """, (slug,)).fetchone()
    if not row or not str(row["file_url"] or "").startswith(prefix):
        raise HTTPException(404, "Catalog video not found")
    directory = (MEDIA_ROOT / upload_id).resolve()
    target = (directory / asset).resolve()
    if not target.is_relative_to(directory) or not target.is_file() or target.name in {"meta.json", "meta.tmp"}:
        raise HTTPException(404, "Media file not found")
    return _media_response(target)


async def _save_upload(upload: UploadFile, destination: Path, limit: int) -> int:
    size = 0
    try:
        with destination.open("wb") as output:
            while chunk := await upload.read(1024 * 1024):
                size += len(chunk)
                if size > limit:
                    output.close()
                    destination.unlink(missing_ok=True)
                    raise HTTPException(413, "Размер видео превышает лимит сервера.")
                output.write(chunk)
    finally:
        await upload.close()
    return size


@router.post("/folders", status_code=201, dependencies=[Depends(same_origin)])
def create_folder(request: Request, key: BrowserKey, token: PrivateSession, folder: Folder):
    _, owner = _owner(request, key, token)
    if owner is None:
        return {"id": str(uuid4())}
    with request.app.state.database.connection() as connection:
        return {"id": add_folder(connection, owner, folder)}


@router.delete("/folders/{folder_id}", dependencies=[Depends(same_origin)])
def remove_folder(folder_id: UUID, request: Request, key: BrowserKey, token: PrivateSession):
    _, owner = _owner(request, key, token)
    if owner is not None:
        with request.app.state.database.connection() as connection:
            delete_folder(connection, owner, folder_id)
    return {"removed": True}


@router.put("/library/{kind}/{item_id}", dependencies=[Depends(same_origin)])
def update_library_item(kind: Literal["upload", "series"], item_id: str, placement: Placement,
                        request: Request, key: BrowserKey, token: PrivateSession):
    _, owner = _owner(request, key, token)
    if owner is None:
        raise HTTPException(503, "Catalog database unavailable")
    with request.app.state.database.connection() as connection:
        set_placement(connection, owner, kind, item_id, placement)
    return {"updated": True}


@router.get("")
def list_uploads(request: Request, key: BrowserKey, token: PrivateSession):
    owner_key, owner = _owner(request, key, token)
    database = request.app.state.database
    folders = []
    series = []
    locations = {}
    if owner is not None:
        with database.connection() as connection:
            folders = list_folders(connection, owner)
            series = list_series(connection, owner)
            rows = connection.execute("""
                SELECT source_key, folder_id::text FROM videos
                WHERE owner_id = %s AND video_type = 'upload' AND processing_status <> 'pending'
            """, (owner,)).fetchall()
            locations = {row["source_key"]: row["folder_id"] for row in rows}
    elif MEDIA_ROOT.exists():
        locations = {directory.name: None for directory in MEDIA_ROOT.iterdir() if directory.is_dir()}

    items = []
    for upload_id, folder_id in locations.items():
        if not UPLOAD_ID.fullmatch(upload_id):
            continue
        directory = MEDIA_ROOT / upload_id
        with _upload_lock(upload_id):
            manifest = _read_manifest_raw(directory / "meta.json")
        if manifest and manifest.get("owner_key") == owner_key:
            _ensure_processing_running(directory.name, directory, manifest, database)
            items.append({**_public_manifest(manifest), "folderId": folder_id})
    items.sort(key=lambda item: item.get("created_at", ""), reverse=True)
    return JSONResponse({"items": items, "folders": folders, "series": series, "placements": owner is not None}, headers={"Cache-Control": "no-store"})


def _finalize_direct_upload(
    request: Request,
    upload_dir: Path,
    upload_id: str,
    title: str,
    owner_key: str,
    user_id: int | None,
    source_name: str,
    original_filename: str,
    size: int,
    en: UploadFile | None,
    ru: UploadFile | None,
) -> None:
    manual_tracks = _save_manual_tracks(upload_dir, upload_id, en, ru)
    manifest = {
        "id": upload_id, "title": title, "owner_key": owner_key,
        "database_id": None, "source_name": source_name, "created_at": datetime.now().isoformat(),
        "status": "processing", "processing_stage": "queued", "processing_progress": 0,
        "url": None, "hls": None, "audio": [],
        "subtitles": manual_tracks, "warnings": [], "wordSourceId": str(uuid4()),
        "uploaded_bytes": size, "total_bytes": size, "original_filename": original_filename,
    }
    database = request.app.state.database
    if database is not None and user_id is not None:
        with database.connection() as connection:
            row = connection.execute("""
                INSERT INTO videos (owner_id, source_key, title, video_type, processing_status)
                VALUES (%s, %s, %s, 'upload', 'processing')
                RETURNING id
            """, (user_id, upload_id, title)).fetchone()
        manifest["database_id"] = row["id"]
    _write_manifest(upload_dir, manifest)


@router.post("", status_code=202, dependencies=[Depends(same_origin)])
async def create_upload(
    request: Request,
    key: BrowserKey,
    token: PrivateSession,
    file: UploadFile = File(...),
    title: Annotated[str, Form(min_length=1, max_length=255)] = "",
    en: UploadFile | None = File(None),
    ru: UploadFile | None = File(None),
):
    title = title.strip()
    if not title or "\x00" in title:
        raise HTTPException(422, "Введите название видео.")
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in VIDEO_EXTENSIONS:
        raise HTTPException(415, "Поддерживаются MP4, MOV, MKV, WebM, M4V и AVI.")
    owner_key, user_id = await run_in_threadpool(_owner, request, key, token)
    upload_id = uuid4().hex
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    upload_dir = MEDIA_ROOT / upload_id
    upload_dir.mkdir()
    source_name = "source" + suffix
    try:
        size = await _save_upload(file, upload_dir / source_name, MAX_UPLOAD_BYTES)
        if size == 0:
            raise HTTPException(400, "Выбран пустой видеофайл.")
        await run_in_threadpool(
            _finalize_direct_upload,
            request, upload_dir, upload_id, title, owner_key, user_id,
            source_name, Path(file.filename or source_name).name, size, en, ru,
        )
    except Exception:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise
    _start_background_processing(upload_id, request.app.state.database)
    return JSONResponse({"id": upload_id, "status": "processing"}, status_code=202, headers={"Cache-Control": "no-store"})


def _create_resumable_session(
    request: Request,
    key: UUID,
    token: bytes,
    title: str,
    filename: str,
    suffix: str,
    size: int,
    en: UploadFile | None,
    ru: UploadFile | None,
    folder_id: UUID | None,
) -> str:
    owner_key, user_id = _owner(request, key, token)
    upload_id = uuid4().hex
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    upload_dir = MEDIA_ROOT / upload_id
    upload_dir.mkdir()
    try:
        tracks = _save_manual_tracks(upload_dir, upload_id, en, ru)
        source_name = "source" + suffix
        (upload_dir / source_name).touch()
        manifest = {
            "id": upload_id, "title": title, "owner_key": owner_key,
            "database_id": None, "source_name": source_name, "created_at": datetime.now().isoformat(),
            "status": "uploading", "processing_stage": None, "processing_progress": 0,
            "url": None, "hls": None, "audio": [],
            "subtitles": tracks, "warnings": [], "wordSourceId": str(uuid4()),
            "uploaded_bytes": 0, "total_bytes": size, "original_filename": Path(filename).name,
        }
        database = request.app.state.database
        if database is not None and user_id is not None:
            with database.connection() as connection:
                require_folder(connection, user_id, folder_id)
                row = connection.execute("""
                    INSERT INTO videos (owner_id, source_key, title, video_type, processing_status, folder_id)
                    VALUES (%s, %s, %s, 'upload', 'uploading', %s) RETURNING id
                """, (user_id, upload_id, title, folder_id)).fetchone()
            manifest["database_id"] = row["id"]
        _write_manifest(upload_dir, manifest)
    except Exception:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise
    return upload_id


@router.post("/start", status_code=201, dependencies=[Depends(same_origin)])
async def start_resumable_upload(
    request: Request,
    key: BrowserKey,
    token: PrivateSession,
    title: Annotated[str, Form(min_length=1, max_length=255)],
    filename: Annotated[str, Form(min_length=1, max_length=255)],
    size: Annotated[int, Form(gt=0)],
    en: UploadFile | None = File(None),
    ru: UploadFile | None = File(None),
    folder_id: UUID | None = Form(None),
):
    title = title.strip()
    suffix = Path(filename).suffix.lower()
    if not title or "\x00" in title:
        raise HTTPException(422, "Введите название видео.")
    if suffix not in VIDEO_EXTENSIONS:
        raise HTTPException(415, "Поддерживаются MP4, MOV, MKV, WebM, M4V и AVI.")
    if size > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Размер видео превышает лимит сервера.")

    upload_id = await run_in_threadpool(
        _create_resumable_session, request, key, token, title, filename, suffix, size, en, ru, folder_id
    )
    return JSONResponse({"id": upload_id, "status": "uploading", "uploaded_bytes": 0, "total_bytes": size},
                        status_code=201, headers={"Cache-Control": "no-store"})


def _create_link_upload_sync(
    request: Request,
    key: UUID,
    token: bytes,
    video_id: str | None,
    url: str,
    title: str,
    en: UploadFile | None,
    ru: UploadFile | None,
    folder_id: UUID | None,
) -> dict:
    owner_key, user_id = _owner(request, key, token)
    upload_id = uuid4().hex
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    upload_dir = MEDIA_ROOT / upload_id
    upload_dir.mkdir()
    try:
        manual_tracks = _save_manual_tracks(upload_dir, upload_id, en, ru)
        if video_id:
            result = import_youtube_video(upload_dir, upload_id, video_id, requested_title=title, manual_tracks=manual_tracks)
        else:
            result = {"title": title, "source_type": "link", "status": "ready", "url": url,
                      "audio": [], "subtitles": manual_tracks, "warnings": []}
        manifest = {
            "id": upload_id,
            "owner_key": owner_key,
            "database_id": None,
            "source_name": "",
            "created_at": datetime.now().isoformat(),
            "wordSourceId": str(uuid4()),
            **result,
        }
        database = request.app.state.database
        if database is not None and user_id is not None:
            duration_ms = round(float(manifest["duration"]) * 1000) if manifest.get("duration") else None
            with database.connection() as connection:
                require_folder(connection, user_id, folder_id)
                row = connection.execute("""
                    INSERT INTO videos (owner_id, source_key, title, video_type, duration_ms, file_url, processing_status, folder_id)
                    VALUES (%s, %s, %s, 'upload', %s, %s, 'ready', %s) RETURNING id
                """, (user_id, upload_id, manifest["title"], duration_ms, manifest["url"], folder_id)).fetchone()
            manifest["database_id"] = row["id"]
        _write_manifest(upload_dir, manifest)
    except MediaProcessingError as error:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise HTTPException(422, str(error)) from error
    except Exception:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise
    return _public_manifest(manifest)


@router.post("/link", status_code=201, dependencies=[Depends(same_origin)])
@router.post("/youtube", status_code=201, dependencies=[Depends(same_origin)])
async def create_link_upload(
    request: Request,
    key: BrowserKey,
    token: PrivateSession,
    url: Annotated[str, Form(min_length=1, max_length=2048)],
    title: Annotated[str, Form(max_length=255)] = "",
    en: UploadFile | None = File(None),
    ru: UploadFile | None = File(None),
    folder_id: UUID | None = Form(None),
):
    video_id = extract_youtube_id(url)
    if request.url.path.endswith("/youtube") and not video_id:
        raise HTTPException(422, "Введите корректную ссылку на видео YouTube.")
    if "\x00" in title:
        raise HTTPException(422, "Некорректное название видео.")
    if not video_id:
        try:
            parsed = urlsplit(url)
            if not title.strip() or parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username:
                raise ValueError
        except ValueError:
            raise HTTPException(422, "Invalid video link or title") from None
    manifest = await run_in_threadpool(_create_link_upload_sync, request, key, token, video_id, url, title.strip(), en, ru, folder_id)
    return JSONResponse(manifest, status_code=201, headers={"Cache-Control": "no-store"})


def _write_upload_chunk(
    request: Request,
    upload_id: str,
    owner_key: str,
    offset: int,
    total: int,
    data: bytearray,
) -> dict:
    directory = MEDIA_ROOT / upload_id
    with _upload_lock(upload_id):
        manifest = _read_manifest_raw(directory / "meta.json")
        if manifest is None or manifest.get("owner_key") != owner_key:
            raise HTTPException(404, "Video not found")
        if manifest.get("status") != "uploading":
            raise HTTPException(409, "Загрузка уже завершена или отменена.")
        source = directory / manifest["source_name"]
        current = source.stat().st_size if source.is_file() else 0
        if current != offset:
            raise HTTPException(409, f"Загрузка продолжается с позиции {current}.")
        with source.open("ab") as output:
            output.write(data)
        manifest["uploaded_bytes"] = current + len(data)
        if manifest["uploaded_bytes"] == total:
            manifest["status"] = "processing"
            manifest["processing_stage"] = "queued"
            manifest["processing_progress"] = 0
            _set_database_status(request.app.state.database, manifest, "processing")
        _write_manifest_unlocked(directory, manifest)
        return {
            "status": manifest["status"],
            "uploaded_bytes": manifest["uploaded_bytes"],
            "total_bytes": total,
            "processing_stage": manifest.get("processing_stage"),
            "processing_progress": manifest.get("processing_progress", 0),
        }


@router.put("/{upload_id}/source", dependencies=[Depends(same_origin)])
async def append_upload_chunk(
    upload_id: str,
    request: Request,
    key: BrowserKey,
    token: PrivateSession,
):
    owner_key, _ = await run_in_threadpool(_owner, request, key, token)
    _, manifest = await run_in_threadpool(_owned_manifest, upload_id, owner_key)
    if manifest.get("status") != "uploading":
        raise HTTPException(409, "Загрузка уже завершена или отменена.")
    try:
        offset = int(request.headers.get("upload-offset", "-1"))
        length = int(request.headers.get("upload-length", "-1"))
    except ValueError:
        raise HTTPException(400, "Некорректные параметры части файла.") from None
    total = int(manifest.get("total_bytes", 0))
    if length != total or offset < 0 or offset >= total:
        raise HTTPException(400, "Позиция загрузки не соответствует файлу.")

    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > CHUNK_BYTES or offset + len(data) > total:
            raise HTTPException(413, "Часть файла превышает допустимый размер.")
    if not data:
        raise HTTPException(400, "Получена пустая часть файла.")

    result = await run_in_threadpool(_write_upload_chunk, request, upload_id, owner_key, offset, total, data)
    if result["status"] == "processing":
        _start_background_processing(upload_id, request.app.state.database)
    return JSONResponse(result, status_code=202, headers={"Cache-Control": "no-store"})


@router.get("/{upload_id}")
def upload_status(upload_id: str, request: Request, key: BrowserKey, token: PrivateSession):
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    _ensure_processing_running(upload_id, directory, manifest, request.app.state.database)
    return JSONResponse(_public_manifest(manifest), headers={"Cache-Control": "no-store"})


@router.post("/{upload_id}/retry", status_code=202, dependencies=[Depends(same_origin)])
def retry_processing(upload_id: str, request: Request, key: BrowserKey, token: PrivateSession):
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") != "failed" or not (directory / manifest.get("source_name", "")).is_file():
        raise HTTPException(409, "Эту загрузку сейчас нельзя повторно обработать.")
    manifest.update(status="processing", error=None, processing_stage="queued", processing_progress=0)
    _write_manifest(directory, manifest)
    _set_database_status(request.app.state.database, manifest, "processing")
    _start_background_processing(upload_id, request.app.state.database)
    return JSONResponse({"status": "processing", "processing_stage": "queued", "processing_progress": 0},
                        status_code=202, headers={"Cache-Control": "no-store"})


@router.post("/{upload_id}/publish", dependencies=[Depends(same_origin)])
def publish_upload(upload_id: str, request: Request, key: BrowserKey, token: PrivateSession, payload: dict):
    _require_catalog_admin(request, token)
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") != "ready" or not (directory / "master.m3u8").is_file():
        raise HTTPException(409, "Видео можно добавить в каталог после завершения обработки.")
    slug = str(payload.get("slug", "")).strip().lower()
    title = str(payload.get("title", "")).strip()
    genre = str(payload.get("genre", "")).strip()
    level = str(payload.get("level", "")).strip().upper()
    try:
        year = int(payload.get("year"))
    except (TypeError, ValueError):
        raise HTTPException(422, "Укажите год выпуска фильма.") from None
    genres = payload.get("genres", [])
    if not isinstance(genres, list):
        genres = []
    genres = list(dict.fromkeys([genre, *[str(value).strip() for value in genres if str(value).strip()]]))
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) or len(slug) > 255 or not 1 <= len(title) <= 255 or not genre or not 1880 <= year <= 2200:
        raise HTTPException(422, "Проверьте название, жанр, год и URL-имя фильма.")

    database = request.app.state.database
    catalog_prefix = f"/api/catalog/{slug}/media/{upload_id}"
    public_file = catalog_prefix + "/master.m3u8"
    cover_url = catalog_prefix + "/poster.jpg"
    with database.connection() as connection:
        existing = connection.execute("""
            SELECT v.id, v.file_url, c.publication_status
            FROM videos v LEFT JOIN catalog_entries c ON c.video_id = v.id
            WHERE v.owner_id IS NULL AND v.source_key = %s FOR UPDATE OF v
        """, (slug,)).fetchone()
        if existing and (existing["file_url"] != public_file or existing["publication_status"] != "archived"):
            raise HTTPException(409, "В каталоге уже есть фильм с таким URL-именем.")
        primary = connection.execute("SELECT id FROM genres WHERE name = %s", (genre,)).fetchone()
        difficulty = connection.execute("SELECT id FROM difficulty_levels WHERE code = %s", (level,)).fetchone()
        if not primary or not difficulty:
            raise HTTPException(422, "Указанный жанр или уровень отсутствует в каталоге.")
        row = existing or connection.execute("""
            INSERT INTO videos (source_key, title, video_type, duration_ms, file_url, processing_status)
            VALUES (%s, %s, 'film', %s, %s, 'ready') RETURNING id
        """, (slug, title, round(float(manifest.get("duration") or 0) * 1000) or None, public_file)).fetchone()
        tracks = {
            "audio": manifest.get("audio", []),
            "subtitles": [
                {**track, "url": catalog_prefix + "/" + track["url"].split("/" + upload_id + "/files/", 1)[1]}
                for track in manifest.get("subtitles", []) if "/" + upload_id + "/files/" in track["url"]
            ],
        }
        connection.execute("UPDATE videos SET media_tracks = %s, title = %s WHERE id = %s", (Jsonb(tracks), title, row["id"]))
        entry = connection.execute("""
            INSERT INTO catalog_entries (video_id, genre_id, level_id, description, title_ru, description_ru, cover_url, release_year,
                                         sort_order, publication_status)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s,
                (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM catalog_entries), 'published')
            ON CONFLICT (video_id) DO UPDATE SET genre_id = excluded.genre_id, level_id = excluded.level_id,
                description = excluded.description, title_ru = excluded.title_ru, description_ru = excluded.description_ru,
                release_year = excluded.release_year, publication_status = 'published'
            RETURNING id
        """, (row["id"], primary["id"], difficulty["id"], str(payload.get("description", ""))[:1000],
              str(payload.get("title_ru", "")).strip()[:255], str(payload.get("description_ru", ""))[:1000], cover_url, year)).fetchone()
        if existing:
            connection.execute("DELETE FROM catalog_entry_genres WHERE catalog_entry_id = %s", (entry["id"],))
        for name in genres:
            genre_row = connection.execute("SELECT id FROM genres WHERE name = %s", (name,)).fetchone()
            if genre_row:
                connection.execute("INSERT INTO catalog_entry_genres (catalog_entry_id, genre_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                                   (entry["id"], genre_row["id"]))
    manifest["catalog_slug"] = slug
    _write_manifest(directory, manifest)
    return JSONResponse({"slug": slug, "file_url": public_file, "cover": cover_url}, headers={"Cache-Control": "no-store"})


@router.get("/{upload_id}/files/{asset:path}")
def uploaded_file(upload_id: str, asset: str, request: Request, token: PrivateSession):
    owner_key, development_admin = _media_owner(request, token)
    if development_admin:
        directory = MEDIA_ROOT / upload_id
        manifest = _read_manifest(upload_id)
    else:
        directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") != "ready":
        raise HTTPException(404, "Media is not ready")
    root = directory.resolve()
    target = (directory / asset).resolve()
    if not target.is_relative_to(root) or not target.is_file() or target.name in {"meta.json", "meta.tmp"}:
        raise HTTPException(404, "Media file not found")
    return _media_response(target)


@router.delete("/{upload_id}", dependencies=[Depends(same_origin)])
def delete_upload(upload_id: str, request: Request, key: BrowserKey, token: PrivateSession):
    owner_key, user_id = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") == "processing":
        _cancel_background_processing(upload_id)
    database = request.app.state.database
    if database is not None and user_id is not None and manifest.get("database_id") is not None:
        with database.connection() as connection:
            if connection.execute("""
                SELECT 1 FROM videos v JOIN catalog_entries c ON c.video_id = v.id
                WHERE v.file_url LIKE %s AND c.publication_status = 'published'
            """, (f"/api/catalog/%/media/{upload_id}/master.m3u8",)).fetchone():
                raise HTTPException(409, "Сначала снимите фильм с публикации в каталоге.")
            connection.execute("DELETE FROM videos WHERE id = %s AND owner_id = %s AND source_key = %s",
                               (manifest["database_id"], user_id, upload_id))
    shutil.rmtree(directory, ignore_errors=True)
    with _LOCKS_GUARD:
        _UPLOAD_LOCKS.pop(upload_id, None)
    return JSONResponse({"removed": True}, headers={"Cache-Control": "no-store"})

