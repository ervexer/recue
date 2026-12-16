from psycopg import Connection


def read_bookmarks(connection: Connection, user_id: int) -> list[dict]:
    return connection.execute("""
        SELECT v.source_key AS slug, v.video_type AS type
        FROM saved_videos s
        JOIN videos v ON v.id = s.video_id
        LEFT JOIN catalog_entries c ON c.video_id = v.id AND c.publication_status = 'published'
        WHERE s.user_id = %s AND (v.owner_id = s.user_id OR (v.owner_id IS NULL AND c.id IS NOT NULL))
        ORDER BY s.saved_at, v.id
    """, (user_id,)).fetchall()


def set_bookmark(connection: Connection, user_id: int, slug: str, saved: bool, private: bool = False) -> bool:
    video = connection.execute("""
        SELECT v.id FROM videos v LEFT JOIN catalog_entries c ON c.video_id = v.id
        WHERE v.source_key = %s AND (
            (%s AND v.owner_id = %s AND v.video_type = 'upload' AND v.processing_status = 'ready')
            OR (%s AND v.owner_id IS NULL AND c.publication_status = 'published'))
    """, (slug, private, user_id, not private)).fetchone()
    if video is None:
        return False

    if saved:
        connection.execute("""
            INSERT INTO saved_videos (user_id, video_id) VALUES (%s, %s) ON CONFLICT DO NOTHING
        """, (user_id, video["id"]))
    else:
        connection.execute("DELETE FROM saved_videos WHERE user_id = %s AND video_id = %s",
                           (user_id, video["id"]))
    return True
