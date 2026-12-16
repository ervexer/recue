"""Compare media manifests with the library index without modifying either."""
import re
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

from ..database import database_url
from .routes import MEDIA_ROOT, UPLOAD_ID, _read_manifest_raw


def check_library(connection, root: Path):
    if not root.is_dir():
        yield f"Media directory unavailable: {root}"
        return
    uploads = {}
    catalog = {}
    for row in connection.execute("""
        SELECT v.id, v.source_key, v.owner_id, v.file_url FROM videos v
        LEFT JOIN catalog_entries c ON c.video_id = v.id
        WHERE (v.video_type = 'upload' AND v.processing_status <> 'pending')
           OR (v.owner_id IS NULL AND c.publication_status = 'published' AND v.file_url IS NOT NULL)
    """):
        if row["owner_id"] is not None:
            uploads[row["source_key"]] = (row["id"], str(row["owner_id"]))
        else:
            match = re.fullmatch(r"/api/catalog/[^/]+/media/([0-9a-f]{32})/master.m3u8", row["file_url"])
            if match:
                catalog[match[1]] = row["source_key"]

    for directory in root.iterdir():
        key = directory.name
        if not UPLOAD_ID.fullmatch(key) or not directory.is_dir():
            continue
        manifest = _read_manifest_raw(directory / "meta.json")
        if not manifest or manifest.get("id") != key:
            yield f"{key}: missing or inconsistent manifest"
            continue
        owner = manifest.get("owner_key")
        if str(owner).isdigit() and uploads.pop(key, None) != (manifest.get("database_id"), owner):
            yield f"{key}: missing or inconsistent upload row"
        slug = catalog.pop(key, None)
        if slug and slug != manifest.get("catalog_slug"):
            yield f"{key}: catalog slug mismatch"
        if str(owner).startswith("catalog") and not slug:
            exists = connection.execute("""
                SELECT 1 FROM videos v JOIN catalog_entries c ON c.video_id = v.id
                WHERE v.owner_id IS NULL AND v.source_key = %s
            """, (manifest.get("catalog_slug"),)).fetchone()
            if not exists:
                yield f"{key}: missing catalog entry"
        if (slug or manifest.get("status") == "ready" and manifest.get("hls")) and not (directory / "master.m3u8").is_file():
            yield f"{key}: missing HLS playlist"

    for key in uploads.keys() | catalog.keys():
        yield f"{key}: database row without a matching media manifest"


if __name__ == "__main__":
    with psycopg.connect(database_url(), row_factory=dict_row) as db:
        db.execute("SET TRANSACTION READ ONLY")
        issues = list(check_library(db, MEDIA_ROOT))
        for issue in issues:
            print(issue)
        print(f"Library discrepancies: {len(issues)}")
        raise SystemExit(int(bool(issues)))
