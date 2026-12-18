import hashlib
import hmac
import re
import secrets
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from threading import Lock
from typing import Annotated, Literal
from uuid import UUID

from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from psycopg import Connection
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, EmailStr, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from .collections import Snapshot, browser_profile, write_snapshot

router = APIRouter(prefix="/api/auth")
BROWSER_KEY = re.compile(r"Bearer ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})", re.I)
SESSION_TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")
COOKIE = "recue_session"
SESSION_AGE = 60 * 60 * 24 * 14
DEV_AGE = 60 * 60 * 8
REGISTER_BODY_LIMIT = 4 * 1024 * 1024
passwords = PasswordHasher()
dummy_hash = passwords.hash(secrets.token_urlsafe(32))
dev_sessions: dict[bytes, datetime] = {}
dev_lock = Lock()
DEV_ACCOUNT = {"id": "local-admin", "name": "admin", "role": "admin", "development": True}


class Registration(BaseModel):
    name: Annotated[str, Field(max_length=120)]
    email: EmailStr
    password: Annotated[str, Field(min_length=8, max_length=128)]
    collections: Snapshot | None = None


class Login(BaseModel):
    identifier: Annotated[str, Field(min_length=1, max_length=254)]
    password: Annotated[str, Field(min_length=1, max_length=128)]


def browser_id(authorization: Annotated[str | None, Header()] = None) -> UUID:
    match = BROWSER_KEY.fullmatch(authorization or "")
    if not match:
        raise HTTPException(401, "A valid browser key is required")
    return UUID(match[1])


def token_hash(token: str | None) -> bytes | None:
    if token and SESSION_TOKEN.fullmatch(token):
        return hashlib.sha256(token.encode("ascii")).digest()
    return None


def account_for(connection: Connection, token: bytes | None, *, lock: bool = False) -> dict | None:
    if token is None:
        return None
    query = """
        SELECT u.id AS user_id, u.name, u.email, u.role, u.collections_revision AS revision,
               u.english_level, u.subtitle_language
        FROM account_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = %s AND s.expires_at > now()
    """
    if lock:
        query += " FOR UPDATE OF u"
    return connection.execute(query, (token,)).fetchone()


def private_session(request: Request) -> bytes:
    token = token_hash(request.cookies.get(COOKIE))
    if token is None or (request.app.state.database is None and not valid_dev_session(request, token)):
        raise HTTPException(401, "Sign in required")
    return token


def authenticated_profile(connection: Connection, request: Request, key: UUID, token: bytes) -> dict:
    if valid_dev_session(request, token):
        return browser_profile(connection, key)
    account = account_for(connection, token, lock=True)
    if account is None:
        raise HTTPException(401, "Sign in required")
    return account


def account_view(account: dict | None) -> dict | None:
    if account:
        return {"id": str(account["user_id"]), "name": account["name"], "email": account["email"], "role": account["role"],
                "englishLevel": account["english_level"] or "B1", "subtitleLanguage": account["subtitle_language"]}
    return None


def response(request: Request, account: dict | None, token: str | None = None, age: int = SESSION_AGE, *, clear: bool = False) -> JSONResponse:
    result = JSONResponse({"account": account}, headers={"Cache-Control": "no-store"})
    if token:
        result.set_cookie(COOKIE, token, max_age=age, httponly=True, samesite="lax",
                          secure=request.url.scheme == "https", path="/api")
    elif clear:
        result.delete_cookie(COOKIE, httponly=True, samesite="lax",
                             secure=request.url.scheme == "https", path="/api")
    return result


def database_for(request: Request):
    database = request.app.state.database
    if database is None:
        raise HTTPException(503, "Connect the database before creating or signing in to an account.")
    return database


def dev_allowed(request: Request) -> bool:
    if not request.app.state.development_admin or not request.client:
        return False
    try:
        return ip_address(request.client.host).is_loopback
    except ValueError:
        return False


def valid_dev_session(request: Request, key: bytes | None) -> bool:
    if not key or not dev_allowed(request):
        return False
    now = datetime.now(UTC)
    with dev_lock:
        return dev_sessions.get(key, now) > now


def new_dev_session(previous: bytes | None) -> str:
    raw = secrets.token_urlsafe(32)
    now = datetime.now(UTC)
    with dev_lock:
        expired = [key for key, expiry in dev_sessions.items() if expiry <= now]
        for key in expired:
            del dev_sessions[key]
        dev_sessions.pop(previous, None)
        dev_sessions[token_hash(raw)] = now + timedelta(seconds=DEV_AGE)
    return raw


def replace_session(connection: Connection, user_id: int, previous: bytes | None) -> str:
    raw = secrets.token_urlsafe(32)
    if previous:
        connection.execute("DELETE FROM account_sessions WHERE token_hash = %s", (previous,))
    connection.execute("""
        INSERT INTO account_sessions (token_hash, user_id, expires_at)
        VALUES (%s, %s, %s)
    """, (token_hash(raw), user_id, datetime.now(UTC) + timedelta(seconds=SESSION_AGE)))
    return raw


def same_origin(request: Request) -> None:
    origin = request.headers.get("origin")
    if origin and origin != f"{request.url.scheme}://{request.url.netloc}":
        raise HTTPException(403, "Origin not allowed")


def translation_session(request: Request, token: Annotated[bytes, Depends(private_session)],
                        _key: Annotated[UUID, Depends(browser_id)], _origin: Annotated[None, Depends(same_origin)]):
    # Verify the session before spending quota and release the connection before network I/O.
    if valid_dev_session(request, token):
        return
    with database_for(request).connection() as connection:
        if account_for(connection, token) is None:
            raise HTTPException(401, "Sign in required")


@router.get("/session")
def session(request: Request):
    key = token_hash(request.cookies.get(COOKIE))
    if valid_dev_session(request, key):
        return response(request, DEV_ACCOUNT)
    if not key or not request.app.state.database:
        return response(request, None)
    with request.app.state.database.connection() as connection:
        account = account_for(connection, key)
    return response(request, account_view(account))


def create_account(request: Request, key: UUID, registration: Registration):
    name = registration.name.strip()
    if not name or "\x00" in name:
        raise HTTPException(422, "Enter a name.")
    database = database_for(request)
    hashed_password = passwords.hash(registration.password)
    previous = token_hash(request.cookies.get(COOKIE))
    with database.connection() as connection:
        if account_for(connection, previous):
            raise HTTPException(409, "Sign out before creating another account.")
        if connection.execute("SELECT id FROM users WHERE lower(email) = %s", (registration.email.lower(),)).fetchone():
            raise HTTPException(409, "This email already has an account.")
        profile = browser_profile(connection, key)
        user_id = profile["user_id"]
        if not profile["revision"] and registration.collections:
            write_snapshot(connection, user_id, registration.collections)
            connection.execute("UPDATE users SET collections_revision = 1 WHERE id = %s", (user_id,))
        try:
            with connection.transaction():
                account = connection.execute("""
                    UPDATE users SET name = %s, email = %s, password_hash = %s, role = 'member'
                    WHERE id = %s RETURNING id AS user_id, name, email, role, english_level, subtitle_language
                """, (name, registration.email.lower(), hashed_password, user_id)).fetchone()
        except UniqueViolation:
            raise HTTPException(409, "This email already has an account.") from None
        connection.execute("UPDATE browser_sessions SET claimed_at = now() WHERE user_id = %s", (user_id,))
        raw = replace_session(connection, user_id, previous)
    if previous and dev_allowed(request):
        with dev_lock:
            dev_sessions.pop(previous, None)
    return response(request, account_view(account), raw)


async def auth_payload(request: Request, model: type[BaseModel], limit: int, invalid: str):
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Expected application/json")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > limit:
            raise HTTPException(413, "The account request is too large.")
        body.extend(chunk)
    try:
        return model.model_validate_json(body)
    except ValidationError:
        raise HTTPException(422, invalid) from None


@router.post("/register", dependencies=[Depends(same_origin)])
async def register(request: Request, key: Annotated[UUID, Depends(browser_id)]):
    data = await auth_payload(request, Registration, REGISTER_BODY_LIMIT,
                              "Enter a valid name, email and a password of at least 8 characters.")
    return await run_in_threadpool(create_account, request, key, data)


def sign_in(request: Request, credentials: Login):
    identifier = credentials.identifier.strip().lower()
    previous = token_hash(request.cookies.get(COOKIE))
    if identifier == "admin" and dev_allowed(request) and hmac.compare_digest(credentials.password.encode(), b"admin"):
        return response(request, DEV_ACCOUNT, new_dev_session(previous), DEV_AGE)
    invalid = HTTPException(401, "Invalid email or password.")
    if identifier == "admin":
        raise invalid
    database = database_for(request)
    with database.connection() as connection:
        account = connection.execute("""
            SELECT id AS user_id, name, email, role, password_hash, english_level, subtitle_language
            FROM users WHERE lower(email) = %s AND role IN ('member', 'admin')
        """, (identifier,)).fetchone()
        digest = account["password_hash"] if account else None
        try:
            passwords.verify(digest or dummy_hash, credentials.password)
        except VerificationError:
            raise invalid from None
        if not digest:
            raise invalid
        raw = replace_session(connection, account["user_id"], previous)
    if previous and dev_allowed(request):
        with dev_lock:
            dev_sessions.pop(previous, None)
    return response(request, account_view(account), raw)


@router.post("/login", dependencies=[Depends(same_origin)])
async def login(request: Request):
    credentials = await auth_payload(request, Login, 4096, "Enter your email or username and password.")
    return await run_in_threadpool(sign_in, request, credentials)


@router.post("/logout", dependencies=[Depends(same_origin)])
def logout(request: Request):
    key = token_hash(request.cookies.get(COOKIE))
    if valid_dev_session(request, key):
        with dev_lock:
            dev_sessions.pop(key, None)
    elif key and request.app.state.database:
        with request.app.state.database.connection() as connection:
            connection.execute("DELETE FROM account_sessions WHERE token_hash = %s", (key,))
    return response(request, None, clear=True)



class ProfileUpdate(BaseModel):
    name: Annotated[str, Field(min_length=1, max_length=120)] | None = None
    englishLevel: Literal["A2", "B1", "B2", "C1"] | None = None
    subtitleLanguage: Literal["en", "ru"] | None = None


def save_profile(request: Request, changes: ProfileUpdate) -> JSONResponse:
    key = token_hash(request.cookies.get(COOKIE))
    if key is None:
        raise HTTPException(401, "Sign in to edit your profile.")
    with database_for(request).connection() as connection:
        account = account_for(connection, key, lock=True)
        if account is None:
            raise HTTPException(401, "Sign in to edit your profile.")
        values = changes.model_dump(exclude_unset=True)
        name = (values.get("name") or account["name"]).strip()
        if not name or "\x00" in name:
            raise HTTPException(422, "Enter a name.")
        profile = connection.execute("""
            UPDATE users SET name = %s, english_level = %s, subtitle_language = %s
            WHERE id = %s
            RETURNING id AS user_id, name, email, role, english_level, subtitle_language
        """, (name, values.get("englishLevel", account["english_level"]),
              values.get("subtitleLanguage", account["subtitle_language"]),
              account["user_id"])).fetchone()
    return response(request, account_view(profile))


@router.patch("/profile", dependencies=[Depends(same_origin)])
async def update_profile(request: Request):
    changes = await auth_payload(request, ProfileUpdate, 4096, "Enter valid profile information.")
    return await run_in_threadpool(save_profile, request, changes)
