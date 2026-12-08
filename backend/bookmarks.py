from psycopg import Connection


def read_bookmarks(connection: Connection, user_id: int) -> list[dict]:
    return connection.execute("""
        SELECT v.source_key AS slug, v.video_type AS type
        FROM saved_videos s
        JOIN videos v ON v.id = s.video_id AND v.owner_id IS NULL
        JOIN catalog_entries c ON c.video_id = v.id AND c.publication_status = 'published'
        WHERE s.user_id = %s ORDER BY s.saved_at, v.id
    """, (user_id,)).fetchall()


def set_bookmark(connection: Connection, user_id: int, slug: str, saved: bool) -> bool:
    video = connection.execute("""
        SELECT v.id FROM videos v JOIN catalog_entries c ON c.video_id = v.id
        WHERE v.source_key = %s AND v.owner_id IS NULL AND c.publication_status = 'published'
    """, (slug,)).fetchone()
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
