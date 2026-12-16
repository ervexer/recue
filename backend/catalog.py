from psycopg import Connection


def read_catalog(connection: Connection) -> dict:
    entries = connection.execute("""
        SELECT v.source_key AS slug, v.title, v.video_type AS type, v.file_url AS url, v.media_tracks, c.description,
            c.title_ru, c.description_ru,
            c.cover_url AS cover, c.release_year AS year, c.release_end_year AS end_year, c.seasons,
            COALESCE(g.name, '') AS genre, COALESCE(l.code, '') AS level,
            ARRAY(
                SELECT tag.name FROM catalog_entry_genres link JOIN genres tag ON tag.id = link.genre_id
                WHERE link.catalog_entry_id = c.id ORDER BY tag.name
            ) AS genres
        FROM catalog_entries c
        JOIN videos v ON v.id = c.video_id AND v.owner_id IS NULL
        LEFT JOIN genres g ON g.id = c.genre_id
        LEFT JOIN difficulty_levels l ON l.id = c.level_id
        WHERE c.publication_status = 'published'
        ORDER BY c.sort_order, c.id
    """).fetchall()
    genres = connection.execute("SELECT name FROM genres ORDER BY name").fetchall()
    levels = connection.execute("SELECT code FROM difficulty_levels ORDER BY sort_order").fetchall()
    return {
        "items": entries,
        "genres": [row["name"] for row in genres],
        "levels": [row["code"] for row in levels],
    }


def remove_catalog_film(connection: Connection, slug: str) -> bool:
    return connection.execute("""
        UPDATE catalog_entries AS catalog
        SET publication_status = 'archived'
        FROM videos AS video
        WHERE catalog.video_id = video.id AND video.source_key = %s
          AND video.owner_id IS NULL AND video.video_type = 'film'
          AND catalog.publication_status IN ('published', 'archived')
        RETURNING catalog.id
    """, (slug,)).fetchone() is not None
