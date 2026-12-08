import psycopg
from psycopg.rows import dict_row

from .database import database_url, migrate


def main() -> None:
    url = database_url()
    if not url:
        raise SystemExit("Set DATABASE_URL in the project .env first.")
    try:
        with psycopg.connect(url, row_factory=dict_row, connect_timeout=15) as connection:
            migrate(connection)
    except psycopg.Error as error:
        raise SystemExit(f"Database migration failed ({error.sqlstate or type(error).__name__}).") from None
    print("RE:CUE database migrations applied.")


if __name__ == "__main__":
    main()
