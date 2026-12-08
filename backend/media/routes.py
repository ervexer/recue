"""Authenticated video upload, processing status, playback, and deletion endpoints."""
from __future__ import annotations

import json
import re
import shutil
import threading
from datetime import datetime
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse

from ..auth import account_for, authenticated_profile, browser_id, private_session, same_origin, valid_dev_session
from .processing import (
    MAX_SUBTITLE_BYTES, MAX_UPLOAD_BYTES, MEDIA_ROOT, VIDEO_EXTENSIONS,
    MediaProcessingError, normalize_sidecar, process_upload,
)

router = APIRouter(prefix="/api/uploads", tags=["uploads"])
catalog_media_router = APIRouter(prefix="/api/catalog", tags=["catalog media"])
PrivateSession = Annotated[bytes, Depends(private_session)]
BrowserKey = Annotated[UUID, Depends(browser_id)]
UPLOAD_ID = re.compile(r"^[0-9a-f]{32}$")
SIDECAR_TYPES = {".srt", ".vtt"}
CHUNK_BYTES = 8 * 1024 * 1024
_CHUNK_LOCK = threading.Lock()


def _manifest_path(upload_id: str) -> Path:
    if not UPLOAD_ID.fullmatch(upload_id):
        raise HTTPException(404, "Video not found")
    return MEDIA_ROOT / upload_id / "meta.json"


def _read_manifest(upload_id: str) -> dict:
    path = _manifest_path(upload_id)
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        raise HTTPException(404, "Video not found") from None


def _write_manifest(upload_dir: Path, manifest: dict) -> None:
    path = upload_dir / "meta.json"
    temporary = upload_dir / "meta.tmp"
    temporary.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)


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
            "id", "title", "status", "url", "hls", "audio", "subtitles", "warnings", "duration",
            "wordSourceId", "error", "uploaded_bytes", "total_bytes", "source_name", "original_filename",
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
            "UPDATE videos SET processing_status = %s, duration_ms = %s, file_url = %s WHERE id = %s AND owner_id = %s",
            (status, round(duration * 1000) if duration else None, file_url, video_id, int(manifest["owner_key"])),
        )


def _process_in_background(upload_id: str, database) -> None:
    upload_dir = MEDIA_ROOT / upload_id
    try:
        manifest = json.loads((upload_dir / "meta.json").read_text(encoding="utf-8"))
        result = process_upload(upload_dir, upload_id, manifest["source_name"])
        manifest.update(result)
        manifest.pop("error", None)
    except Exception as error:
        manifest.update(status="failed", error=str(error)[:500])
    _write_manifest(upload_dir, manifest)
    try:
        _set_database_status(database, manifest, manifest["status"], manifest.get("duration"))
    except Exception:
        # The media files remain available; status is still recoverable from its manifest.
        pass


def _media_response(path: Path) -> FileResponse:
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


@router.get("")
def list_uploads(request: Request, key: BrowserKey, token: PrivateSession):
    owner_key, _ = _owner(request, key, token)
    items = []
    if not MEDIA_ROOT.exists():
        return JSONResponse({"items": []}, headers={"Cache-Control": "no-store"})
    for directory in MEDIA_ROOT.iterdir():
        if not directory.is_dir() or not UPLOAD_ID.fullmatch(directory.name):
            continue
        try:
            manifest = json.loads((directory / "meta.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        if manifest.get("owner_key") == owner_key:
            items.append(_public_manifest(manifest))
    items.sort(key=lambda item: item.get("created_at", ""), reverse=True)
    return JSONResponse({"items": items}, headers={"Cache-Control": "no-store"})


@router.post("", status_code=202, dependencies=[Depends(same_origin)])
async def create_upload(
    request: Request,
    tasks: BackgroundTasks,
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
    owner_key, user_id = _owner(request, key, token)
    upload_id = uuid4().hex
    MEDIA_ROOT.mkdir(parents=True, exist_ok=True)
    upload_dir = MEDIA_ROOT / upload_id
    upload_dir.mkdir()
    source_name = "source" + suffix
    try:
        size = await _save_upload(file, upload_dir / source_name, MAX_UPLOAD_BYTES)
        if size == 0:
            raise HTTPException(400, "Выбран пустой видеофайл.")
        manual_tracks = _save_manual_tracks(upload_dir, upload_id, en, ru)

        manifest = {
            "id": upload_id, "title": title, "owner_key": owner_key,
            "database_id": None, "source_name": source_name, "created_at": datetime.now().isoformat(),
            "status": "processing", "url": None, "hls": None, "audio": [],
            "subtitles": manual_tracks, "warnings": [], "wordSourceId": str(uuid4()),
            "uploaded_bytes": size, "total_bytes": size, "original_filename": Path(file.filename or source_name).name,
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
    except Exception:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise
    tasks.add_task(_process_in_background, upload_id, request.app.state.database)
    return JSONResponse({"id": upload_id, "status": "processing"}, status_code=202, headers={"Cache-Control": "no-store"})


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
):
    title = title.strip()
    suffix = Path(filename).suffix.lower()
    if not title or "\x00" in title:
        raise HTTPException(422, "Введите название видео.")
    if suffix not in VIDEO_EXTENSIONS:
        raise HTTPException(415, "Поддерживаются MP4, MOV, MKV, WebM, M4V и AVI.")
    if size > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "Размер видео превышает лимит сервера.")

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
            "status": "uploading", "url": None, "hls": None, "audio": [],
            "subtitles": tracks, "warnings": [], "wordSourceId": str(uuid4()),
            "uploaded_bytes": 0, "total_bytes": size, "original_filename": Path(filename).name,
        }
        database = request.app.state.database
        if database is not None and user_id is not None:
            with database.connection() as connection:
                row = connection.execute("""
                    INSERT INTO videos (owner_id, source_key, title, video_type, processing_status)
                    VALUES (%s, %s, %s, 'upload', 'uploading') RETURNING id
                """, (user_id, upload_id, title)).fetchone()
            manifest["database_id"] = row["id"]
        _write_manifest(upload_dir, manifest)
    except Exception:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise
    return JSONResponse({"id": upload_id, "status": "uploading", "uploaded_bytes": 0, "total_bytes": size},
                        status_code=201, headers={"Cache-Control": "no-store"})


@router.put("/{upload_id}/source", dependencies=[Depends(same_origin)])
async def append_upload_chunk(
    upload_id: str,
    request: Request,
    tasks: BackgroundTasks,
    key: BrowserKey,
    token: PrivateSession,
):
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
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
    source = directory / manifest["source_name"]
    with _CHUNK_LOCK:
        current = source.stat().st_size
        if current != offset:
            raise HTTPException(409, f"Загрузка продолжается с позиции {current}.")
        with source.open("ab") as output:
            output.write(data)
        manifest["uploaded_bytes"] = current + len(data)
        if manifest["uploaded_bytes"] == total:
            manifest["status"] = "processing"
            _set_database_status(request.app.state.database, manifest, "processing")
        _write_manifest(directory, manifest)

    if manifest["status"] == "processing":
        tasks.add_task(_process_in_background, upload_id, request.app.state.database)
    return JSONResponse({"status": manifest["status"], "uploaded_bytes": manifest["uploaded_bytes"],
                         "total_bytes": total}, status_code=202, headers={"Cache-Control": "no-store"})


@router.get("/{upload_id}")
def upload_status(upload_id: str, request: Request, key: BrowserKey, token: PrivateSession):
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") == "uploading":
        manifest["uploaded_bytes"] = (directory / manifest["source_name"]).stat().st_size
    return JSONResponse(_public_manifest(manifest), headers={"Cache-Control": "no-store"})


@router.post("/{upload_id}/retry", status_code=202, dependencies=[Depends(same_origin)])
def retry_processing(upload_id: str, request: Request, tasks: BackgroundTasks, key: BrowserKey, token: PrivateSession):
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") != "failed" or not (directory / manifest.get("source_name", "")).is_file():
        raise HTTPException(409, "Эту загрузку сейчас нельзя повторно обработать.")
    manifest.update(status="processing", error=None)
    _write_manifest(directory, manifest)
    _set_database_status(request.app.state.database, manifest, "processing")
    tasks.add_task(_process_in_background, upload_id, request.app.state.database)
    return JSONResponse({"status": "processing"}, status_code=202, headers={"Cache-Control": "no-store"})


@router.post("/{upload_id}/publish", dependencies=[Depends(same_origin)])
async def publish_upload(upload_id: str, request: Request, key: BrowserKey, token: PrivateSession):
    _require_catalog_admin(request, token)
    owner_key, _ = _owner(request, key, token)
    directory, manifest = _owned_manifest(upload_id, owner_key)
    if manifest.get("status") != "ready" or not (directory / "master.m3u8").is_file():
        raise HTTPException(409, "Видео можно добавить в каталог после завершения обработки.")
    payload = await request.json()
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
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) or not title or not genre or not 1880 <= year <= 2200:
        raise HTTPException(422, "Проверьте название, жанр, год и URL-имя фильма.")

    database = request.app.state.database
    catalog_prefix = f"/api/catalog/{slug}/media/{upload_id}"
    public_file = catalog_prefix + "/master.m3u8"
    cover_url = catalog_prefix + "/poster.jpg"
    with database.connection() as connection:
        if connection.execute("SELECT 1 FROM videos WHERE owner_id IS NULL AND source_key = %s", (slug,)).fetchone():
            raise HTTPException(409, "В каталоге уже есть фильм с таким URL-именем.")
        primary = connection.execute("SELECT id FROM genres WHERE name = %s", (genre,)).fetchone()
        difficulty = connection.execute("SELECT id FROM difficulty_levels WHERE code = %s", (level,)).fetchone()
        if not primary or not difficulty:
            raise HTTPException(422, "Указанный жанр или уровень отсутствует в каталоге.")
        row = connection.execute("""
            INSERT INTO videos (source_key, title, video_type, duration_ms, file_url, processing_status)
            VALUES (%s, %s, 'film', %s, %s, 'ready') RETURNING id
        """, (slug, title, round(float(manifest.get("duration") or 0) * 1000) or None, public_file)).fetchone()
        entry = connection.execute("""
            INSERT INTO catalog_entries (video_id, genre_id, level_id, description, cover_url, release_year,
                                         sort_order, publication_status)
            VALUES (%s, %s, %s, %s, %s, %s,
                (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM catalog_entries), 'published') RETURNING id
        """, (row["id"], primary["id"], difficulty["id"], str(payload.get("description", ""))[:1000], cover_url, year)).fetchone()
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
        raise HTTPException(409, "Видео сейчас обрабатывается. Дождитесь завершения и попробуйте снова.")
    database = request.app.state.database
    if database is not None and user_id is not None and manifest.get("database_id") is not None:
        with database.connection() as connection:
            connection.execute("DELETE FROM videos WHERE id = %s AND owner_id = %s",
                               (manifest["database_id"], user_id))
    shutil.rmtree(directory)
    return JSONResponse({"removed": True}, headers={"Cache-Control": "no-store"})

