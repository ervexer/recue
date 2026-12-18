import logging
import os
from contextlib import asynccontextmanager, contextmanager
from threading import Lock
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from psycopg import Error as DatabaseError
from psycopg_pool import PoolTimeout
from pydantic import BaseModel, Field, StrictBool, ValidationError
from starlette.concurrency import run_in_threadpool

from .ai import router as ai_router
from .auth import account_for, authenticated_profile, browser_id, private_session, router as auth_router, same_origin, valid_dev_session
from .bookmarks import read_bookmarks, set_bookmark
from .catalog import read_catalog, remove_catalog_film
from .collections import Update, sync_collections
from .database import create_pool, database_url, migrate
from .media import catalog_media_router, router as media_router
from .media.processing import MAX_SUBTITLE_BYTES, MAX_UPLOAD_BYTES
from .translator import router as translator_router

BODY_LIMIT = 4 * 1024 * 1024
logger = logging.getLogger(__name__)
PrivateSession = Annotated[bytes, Depends(private_session)]


class Database:
    def __init__(self, url: str):
        self.pool = create_pool(url)
        self.ready = False
        self.migration_lock = Lock()

    @contextmanager
    def connection(self):
        try:
            with self.pool.connection() as connection:
                if not self.ready:
                    with self.migration_lock:
                        if not self.ready:
                            migrate(connection)
                            self.ready = True
                yield connection
        except (DatabaseError, PoolTimeout, ValidationError) as error:
            logger.warning("RE:CUE database request failed (%s)", getattr(error, "sqlstate", None) or type(error).__name__)
            raise HTTPException(503, "Database unavailable") from None


@asynccontextmanager
async def lifespan(app: FastAPI):
    url = database_url()
    database = Database(url) if url else None
    app.state.database = database
    app.state.development_admin = os.getenv("RECUE_DEV_ADMIN") == "1"
    if database:
        database.pool.open()
    try:
        yield
    finally:
        if database:
            await run_in_threadpool(database.pool.close)


app = FastAPI(
    title="RE:CUE API",
    lifespan=lifespan,
    telemetry={"tracing": False, "metrics": False, "logs": False, "auto_configure": False},
)


app.include_router(auth_router)
app.include_router(media_router)
app.include_router(catalog_media_router)
app.include_router(ai_router)
app.include_router(translator_router)


def reply(body: dict, status: int = 200) -> JSONResponse:
    return JSONResponse(body, status_code=status, headers={"Cache-Control": "no-store"})


@app.get("/api/ready")
def ready(request: Request):
    database = request.app.state.database
    if database is None:
        return reply({"ready": False}, 503)
    with database.connection() as connection:
        connection.execute("SELECT 1")
    return reply({"ready": True})


@app.get("/api/catalog")
def catalog(request: Request):
    database = request.app.state.database
    if not database:
        return reply({"configured": False})
    with database.connection() as connection:
        return reply({"configured": True, **read_catalog(connection)})


def require_admin(connection, request: Request, token: bytes):
    if not valid_dev_session(request, token):
        account = account_for(connection, token, lock=True)
        if account is None:
            raise HTTPException(401, "Sign in required")
        if account["role"] != "admin":
            raise HTTPException(403, "Administrator access required")


class FilmDetails(BaseModel):
    title: str = Field(min_length=1, max_length=255)
    title_ru: str | None = Field(default=None, max_length=255)
    description: str | None = Field(default=None, max_length=1000)
    description_ru: str | None = Field(default=None, max_length=1000)
    genre: str
    year: int = Field(ge=1880, le=2200)
    level: str


@app.patch("/api/catalog/{slug}", dependencies=[Depends(same_origin)])
def edit_catalog_film(slug: str, request: Request, token: PrivateSession, details: FilmDetails):
    database = request.app.state.database
    if database is None:
        raise HTTPException(503, "Catalog database unavailable")
    with database.connection() as connection:
        require_admin(connection, request, token)
        entry = connection.execute("""
            SELECT c.id, c.video_id, c.genre_id FROM catalog_entries c JOIN videos v ON v.id = c.video_id
            WHERE v.source_key = %s AND v.owner_id IS NULL AND v.video_type = 'film'
              AND c.publication_status = 'published' FOR UPDATE
        """, (slug,)).fetchone()
        if not entry:
            raise HTTPException(404, "Film not found")
        genre = connection.execute("SELECT id FROM genres WHERE name = %s", (details.genre,)).fetchone()
        level = connection.execute("SELECT id FROM difficulty_levels WHERE code = %s", (details.level,)).fetchone()
        if not genre or not level or not details.title.strip():
            raise HTTPException(422, "Invalid film details")
        connection.execute("UPDATE videos SET title = %s WHERE id = %s", (details.title.strip(), entry["video_id"]))
        connection.execute("""
            UPDATE catalog_entries SET genre_id = %s, level_id = %s, release_year = %s,
                title_ru = COALESCE(%s, title_ru), description = COALESCE(%s, description),
                description_ru = COALESCE(%s, description_ru)
            WHERE id = %s
        """, (genre["id"], level["id"], details.year, details.title_ru, details.description,
              details.description_ru, entry["id"]))
        connection.execute("DELETE FROM catalog_entry_genres WHERE catalog_entry_id = %s AND genre_id = %s",
                           (entry["id"], entry["genre_id"]))
        connection.execute("""
            INSERT INTO catalog_entry_genres (catalog_entry_id, genre_id) VALUES (%s, %s) ON CONFLICT DO NOTHING
        """, (entry["id"], genre["id"]))
    return reply({"updated": True})


@app.delete("/api/catalog/{slug}", dependencies=[Depends(same_origin)])
def delete_catalog_film(slug: str, request: Request, token: PrivateSession):
    database = request.app.state.database
    if database is None:
        raise HTTPException(503, "Catalog database unavailable")
    with database.connection() as connection:
        require_admin(connection, request, token)
        if not remove_catalog_film(connection, slug):
            raise HTTPException(404, "Film not found")
    return reply({"removed": True})


@app.get("/api/collections")
def collections(request: Request, token: PrivateSession, key: Annotated[UUID, Depends(browser_id)]):
    database = request.app.state.database
    if not database:
        return reply({"configured": False})
    with database.connection() as connection:
        _, data = sync_collections(connection, authenticated_profile(connection, request, key, token))
    return reply({"configured": True, **data})


def save_update(database: Database, request: Request, key: UUID, token: bytes, update: Update) -> JSONResponse:
    with database.connection() as connection:
        status, data = sync_collections(connection, authenticated_profile(connection, request, key, token), update)
    return reply(data, status)


@app.put("/api/collections")
async def save_collections(request: Request, token: PrivateSession, key: Annotated[UUID, Depends(browser_id)]):
    database = request.app.state.database
    if not database:
        return reply({"configured": False}, 503)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Expected application/json")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > BODY_LIMIT:
            raise HTTPException(413, "Collection update is too large")
        body.extend(chunk)
    try:
        update = Update.model_validate_json(body)
    except ValidationError:
        raise HTTPException(400, "Invalid collection update") from None
    return await run_in_threadpool(save_update, database, request, key, token, update)


class Playback(BaseModel):
    source: Literal["public", "private"]
    slug: str = Field(min_length=1, max_length=255)
    position: int = Field(ge=0, le=10**12)
    watched: StrictBool
    modified: int = Field(ge=0, le=10**15)


@app.get("/api/playback")
def playback(request: Request, token: PrivateSession, key: Annotated[UUID, Depends(browser_id)]):
    database = request.app.state.database
    if not database:
        return reply({"configured": False})
    with database.connection() as connection:
        user = authenticated_profile(connection, request, key, token)["user_id"]
        items = connection.execute("""
            SELECT CASE WHEN v.owner_id IS NULL THEN 'public' ELSE 'private' END AS source,
                   v.source_key AS slug, p.position_ms AS position, p.watched, p.client_time AS modified
            FROM viewing_progress p JOIN videos v ON v.id = p.video_id
            LEFT JOIN catalog_entries c ON c.video_id = v.id
            WHERE p.user_id = %s AND (v.owner_id = %s OR c.publication_status = 'published')
        """, (user, user)).fetchall()
    return reply({"configured": True, "items": items})


@app.put("/api/playback", dependencies=[Depends(same_origin)])
def save_playback(request: Request, token: PrivateSession, data: Playback,
                  key: Annotated[UUID, Depends(browser_id)]):
    database = request.app.state.database
    if not database:
        return reply({"configured": False})
    with database.connection() as connection:
        user = authenticated_profile(connection, request, key, token)["user_id"]
        video = connection.execute("""
            SELECT v.id FROM videos v LEFT JOIN catalog_entries c ON c.video_id = v.id
            WHERE v.source_key = %s AND (
                (%s AND v.owner_id = %s) OR
                (%s AND v.owner_id IS NULL AND c.publication_status = 'published'))
        """, (data.slug, data.source == "private", user, data.source == "public")).fetchone()
        if not video:
            raise HTTPException(404, "Video not found")
        connection.execute("""
            INSERT INTO viewing_progress (user_id, video_id, position_ms, watched, client_time)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (user_id, video_id) DO UPDATE
            SET position_ms = excluded.position_ms, watched = excluded.watched,
                updated_at = now(), client_time = excluded.client_time
            WHERE viewing_progress.client_time < excluded.client_time
        """, (user, video["id"], data.position, data.watched, data.modified))
    return reply({"configured": True})


class Bookmark(BaseModel):
    saved: StrictBool
    private: StrictBool = False


@app.get("/api/saved-videos")
def saved_videos(request: Request, token: PrivateSession, key: Annotated[UUID, Depends(browser_id)]):
    database = request.app.state.database
    if not database:
        return reply({"configured": False})
    with database.connection() as connection:
        profile = authenticated_profile(connection, request, key, token)
        return reply({"configured": True, "items": read_bookmarks(connection, profile["user_id"])})


@app.put("/api/saved-videos/{slug}")
def save_video(slug: str, request: Request, payload: Bookmark, token: PrivateSession,
               key: Annotated[UUID, Depends(browser_id)]):
    database = request.app.state.database
    if not database:
        return reply({"configured": False})
    with database.connection() as connection:
        profile = authenticated_profile(connection, request, key, token)
        found = set_bookmark(connection, profile["user_id"], slug, payload.saved, payload.private)
        if not found:
            raise HTTPException(404, "Video not found")
    return reply({"configured": True, "saved": payload.saved})



@app.middleware("http")
async def upload_body_limit(request: Request, call_next):
    if request.url.path == "/api/uploads" and request.method == "POST":
        length = request.headers.get("content-length")
        maximum = MAX_UPLOAD_BYTES + 2 * MAX_SUBTITLE_BYTES + 1024 * 1024
        if length is None:
            return reply({"detail": "Content-Length is required for video uploads."}, 411)
        try:
            size = int(length)
        except ValueError:
            return reply({"detail": "Invalid Content-Length."}, 400)
        if size > maximum:
            return reply({"detail": "The upload exceeds the server limit."}, 413)
    return await call_next(request)
