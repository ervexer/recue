import os
from pathlib import Path

from dotenv import load_dotenv
from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

BACKEND_DIR = Path(__file__).resolve().parent


def database_url() -> str:
    load_dotenv(BACKEND_DIR.parent / ".env", interpolate=False)
    return os.getenv("DATABASE_URL", "").strip()


def create_pool(url: str) -> ConnectionPool:
    return ConnectionPool(
        url,
        kwargs={"connect_timeout": 10, "row_factory": dict_row, "prepare_threshold": None},
        open=False,
        min_size=0,
        max_size=5,
        timeout=18,
    )


def migrate(connection: Connection) -> None:
    with connection.transaction():
        connection.execute("SELECT pg_advisory_xact_lock(814062510)")
        connection.execute("""
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version text PRIMARY KEY,
                applied_at timestamptz NOT NULL DEFAULT now()
            )
        """)
        applied = {row["version"] for row in connection.execute("SELECT version FROM schema_migrations")}
        for migration in sorted((BACKEND_DIR / "migrations").glob("*.sql")):
            if migration.name in applied:
                continue
            connection.execute(migration.read_text(encoding="utf-8"), prepare=False)
            connection.execute("INSERT INTO schema_migrations (version) VALUES (%s)", (migration.name,))
