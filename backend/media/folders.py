from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from psycopg import Connection
from pydantic import BaseModel, Field, StrictBool


class Folder(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=240)
    level: Literal["", "A2", "B1", "B2", "C1"] = ""
    parentId: UUID | None = None


class Placement(BaseModel):
    folderId: UUID | None
    hidden: StrictBool = False


def list_series(connection: Connection, owner: int) -> list[dict]:
    return connection.execute("""
        SELECT v.source_key AS id, s.folder_id::text AS "folderId", s.hidden
        FROM upload_series s JOIN videos v ON v.id = s.video_id
        WHERE s.owner_id = %s
    """, (owner,)).fetchall()


def set_placement(connection: Connection, owner: int, kind: Literal["upload", "series"],
                  key: str, placement: Placement):
    folder = placement.folderId
    if placement.hidden and (kind != "series" or folder is not None):
        raise HTTPException(422, "Invalid folder.")
    require_folder(connection, owner, folder)
    if kind == "upload":
        row = connection.execute("""
            UPDATE videos SET folder_id = %s
            WHERE owner_id = %s AND source_key = %s AND video_type = 'upload'
              AND processing_status = 'ready' RETURNING id
        """, (folder, owner, key)).fetchone()
    else:
        row = connection.execute("""
            INSERT INTO upload_series(owner_id, video_id, folder_id, hidden)
            SELECT %s, v.id, %s, %s FROM videos v JOIN catalog_entries c ON c.video_id = v.id
            WHERE v.owner_id IS NULL AND v.source_key = %s AND v.video_type = 'series'
              AND c.publication_status = 'published'
            ON CONFLICT (owner_id, video_id) DO UPDATE
                SET folder_id = excluded.folder_id, hidden = excluded.hidden
            RETURNING video_id
        """, (owner, folder, placement.hidden, key)).fetchone()
    if not row:
        raise HTTPException(404, "Video unavailable.")


def list_folders(connection: Connection, owner: int) -> list[dict]:
    return connection.execute("""
        SELECT id::text, parent_id::text AS "parentId", name, description, level
        FROM upload_folders WHERE owner_id = %s ORDER BY created_at, id
    """, (owner,)).fetchall()


def require_folder(connection: Connection, owner: int, folder_id: UUID | None):
    if folder_id is None:
        return None
    row = connection.execute("""
        SELECT parent_id FROM upload_folders WHERE owner_id = %s AND id = %s FOR KEY SHARE
    """, (owner, folder_id)).fetchone()
    if not row:
        raise HTTPException(404, "Folder not found.")
    return row["parent_id"]


def add_folder(connection: Connection, owner: int, folder: Folder) -> str:
    parent = folder.parentId
    for _ in range(2):
        if parent is None:
            break
        parent = require_folder(connection, owner, parent)
    if parent is not None or not folder.name.strip() or "\x00" in folder.name + folder.description:
        raise HTTPException(422, "Invalid folder.")
    row = connection.execute("""
        INSERT INTO upload_folders (owner_id, id, parent_id, name, description, level)
        VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING RETURNING id::text
    """, (owner, uuid4(), folder.parentId, folder.name.strip(), folder.description, folder.level or None)).fetchone()
    if not row:
        raise HTTPException(409, "A folder with this name already exists here.")
    return row["id"]


def delete_folder(connection: Connection, owner: int, folder_id: UUID):
    # Lock the subtree before moving its videos, including unfinished uploads.
    rows = connection.execute("""
        WITH RECURSIVE tree AS (
            SELECT id FROM upload_folders WHERE owner_id = %s AND id = %s
            UNION ALL
            SELECT f.id FROM upload_folders f JOIN tree t ON t.id = f.parent_id WHERE f.owner_id = %s
        )
        SELECT id, parent_id FROM upload_folders
        WHERE owner_id = %s AND id IN (SELECT id FROM tree) FOR UPDATE
    """, (owner, folder_id, owner, owner)).fetchall()
    parents = {row["id"]: row["parent_id"] for row in rows}
    if folder_id not in parents:
        raise HTTPException(404, "Folder not found.")
    connection.execute("""
        UPDATE videos SET folder_id = %s WHERE owner_id = %s AND folder_id = ANY(%s::uuid[])
    """, (parents[folder_id], owner, list(parents)))
    connection.execute("""
        UPDATE upload_series SET folder_id = %s WHERE owner_id = %s AND folder_id = ANY(%s::uuid[])
    """, (parents[folder_id], owner, list(parents)))
    connection.execute("DELETE FROM upload_folders WHERE owner_id = %s AND id = %s", (owner, folder_id))
