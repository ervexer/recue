"""Run with python -m unittest discover -s tests. Database tests use TEST_DATABASE_URL."""
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID, uuid4

import psycopg
from fastapi import HTTPException
from psycopg.rows import dict_row

from backend.ai import AnalyzeRequest, _analyze_sync
from backend.collections import Snapshot, read_snapshot, write_snapshot
from backend.bookmarks import read_bookmarks, set_bookmark
from backend.database import migrate
from backend.media import routes
from backend.media.check_library import check_library
from backend.media.processing import normalize_sidecar, process_upload
from backend.media.folders import Folder, Placement, add_folder, delete_folder, list_folders, list_series, set_placement


class UploadTests(unittest.TestCase):
    def test_missing_upload_row_is_reported_without_removing_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / uuid4().hex
            directory.mkdir()
            manifest = {"id": directory.name, "database_id": 42, "owner_key": "1", "status": "ready",
                        "hls": "/master.m3u8"}
            (directory / "meta.json").write_text(json.dumps(manifest))
            (directory / "master.m3u8").touch()
            rows = []
            db = SimpleNamespace(execute=lambda sql: rows)
            self.assertEqual(list(check_library(db, root)), [directory.name + ": missing or inconsistent upload row"])
            rows.append({"id": 42, "owner_id": 1, "source_key": directory.name})
            self.assertEqual(list(check_library(db, root)), [])

    def test_srt_converts_both_timestamps(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "subtitles.vtt"
            normalize_sidecar(b"1\r\n00:00:01,100 --> 00:00:02,250\r\n1,000", "subtitles.srt", output)
            self.assertEqual(output.read_text(), "WEBVTT\n\n1\n00:00:01.100 --> 00:00:02.250\n1,000\n")

    def test_old_playlist_escapes_literal_percent(self):
        with tempfile.TemporaryDirectory() as tmp:
            playlist = Path(tmp) / "stream_270p.m3u8"
            playlist.write_bytes(b'#EXT-X-MAP:URI="init_%v.mp4"')
            (playlist.parent / "init_%v.mp4").touch()
            self.assertIn(b"init_%25v.mp4", routes._media_response(playlist).body)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "Requires FFmpeg")
    def test_single_variant_playlist_is_playable(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            source = directory / "source.mp4"
            subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                            "color=blue:s=480x270:r=12:d=3", "-c:v", "libx264", str(source)], check=True, timeout=30)
            result = process_upload(directory, uuid4().hex, source.name)
            self.assertEqual(result["status"], "ready")
            self.assertTrue((directory / "init.mp4").is_file())
            self.assertIn('URI="init.mp4"', (directory / "stream_270p.m3u8").read_text())
            subprocess.run(["ffmpeg", "-loglevel", "error", "-xerror", "-i", str(directory / "master.m3u8"),
                            "-frames:v", "3", "-f", "null", "-"], check=True, timeout=30)

    def test_last_chunk_survives_interrupted_manifest_write(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(routes, "_start_background_processing") as start:
            directory = Path(tmp)
            upload_id = uuid4().hex
            manifest = {"status": "uploading", "total_bytes": 6, "uploaded_bytes": 0, "source_name": "video.mp4"}
            (directory / "meta.json").write_text(json.dumps(manifest))
            source = directory / "video.mp4"
            source.write_bytes(b"abc")
            routes._ensure_processing_running(upload_id, directory, manifest, None)
            self.assertEqual(manifest["uploaded_bytes"], 3)
            start.assert_not_called()
            source.write_bytes(b"abcdef")
            routes._ensure_processing_running(upload_id, directory, manifest, None)
            self.assertEqual(json.loads((directory / "meta.json").read_text())["status"], "processing")
            start.assert_called_once_with(upload_id, None)

    def test_queue_limits_concurrency_and_skips_cancelled_or_duplicate_jobs(self):
        release, started, done = threading.Event(), threading.Event(), threading.Event()
        order = []

        def process(upload_id, database, cancel):
            order.append(upload_id)
            if upload_id == "first":
                started.set()
                release.wait(5)
            else:
                done.set()

        with patch.object(routes, "_WORKERS", 1), patch.object(routes, "_process_in_background", process):
            try:
                routes._start_background_processing("first", None)
                self.assertTrue(started.wait(2))
                for upload_id in ["second", "second", "third", "first"]:
                    routes._start_background_processing(upload_id, None)
                routes._cancel_background_processing("third")
                self.assertEqual(order, ["first"])
            finally:
                release.set()
            self.assertTrue(done.wait(2))
            self.assertEqual(order, ["first", "second"])


@unittest.skipUnless(os.getenv("TEST_DATABASE_URL"), "Set TEST_DATABASE_URL to run PostgreSQL tests")
class LibraryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = psycopg.connect(os.environ["TEST_DATABASE_URL"], row_factory=dict_row)
        cls.addClassCleanup(cls.db.close)
        cls.addClassCleanup(cls.db.rollback)
        schema = "recue_test_" + uuid4().hex
        cls.db.execute("CREATE SCHEMA " + schema)
        cls.db.execute("SET LOCAL search_path TO " + schema)
        migrate(cls.db)
        migrate(cls.db)

    def setUp(self):
        self.owner = self.db.execute("INSERT INTO users DEFAULT VALUES RETURNING id").fetchone()["id"]

    def folder(self, name, parent=None):
        return UUID(add_folder(self.db, self.owner, Folder(name=name, parentId=parent)))

    def test_nested_delete_moves_pending_and_ready_videos(self):
        parent = self.folder("Library")
        child = self.folder("Season", parent)
        nested = self.folder("Extras", child)
        with self.assertRaises(HTTPException):
            self.folder("Too deep", nested)
        for state in ("uploading", "processing", "ready"):
            self.db.execute("""
                INSERT INTO videos (owner_id, folder_id, source_key, title, video_type, processing_status)
                VALUES (%s, %s, %s, 'Example', 'upload', %s)
            """, (self.owner, nested, uuid4().hex, state))
        delete_folder(self.db, self.owner, child)
        self.assertEqual([item["id"] for item in list_folders(self.db, self.owner)], [str(parent)])
        rows = self.db.execute("SELECT folder_id FROM videos WHERE owner_id = %s", (self.owner,))
        self.assertEqual([row["folder_id"] for row in rows], [parent] * 3)

    def test_move_upload_and_remove_series_per_user(self):
        folder = self.folder("My shows")
        child = self.folder("Season", folder)
        key = uuid4().hex
        self.db.execute("""
            INSERT INTO videos (owner_id, source_key, title, video_type, processing_status)
            VALUES (%s, %s, 'Test', 'upload', 'ready')
        """, (self.owner, key))
        other = self.db.execute("INSERT INTO users DEFAULT VALUES RETURNING id").fetchone()["id"]
        for kind, source in (("upload", key), ("series", "supernatural")):
            with self.assertRaises(HTTPException):
                set_placement(self.db, other, kind, source, Placement(folderId=child))
            set_placement(self.db, self.owner, kind, source, Placement(folderId=child))
        with self.assertRaises(HTTPException):
            set_placement(self.db, other, "upload", key, Placement(folderId=None))
        delete_folder(self.db, self.owner, child)
        self.assertEqual(list_series(self.db, self.owner)[0]["folderId"], str(folder))
        self.assertEqual(self.db.execute("SELECT folder_id FROM videos WHERE source_key=%s", (key,)).fetchone()["folder_id"], folder)
        set_placement(self.db, self.owner, "upload", key, Placement(folderId=None))
        self.assertIsNone(self.db.execute("SELECT folder_id FROM videos WHERE source_key=%s", (key,)).fetchone()["folder_id"])
        set_placement(self.db, self.owner, "series", "supernatural", Placement(folderId=None, hidden=True))
        self.assertTrue(list_series(self.db, self.owner)[0]["hidden"])
        self.assertEqual(list_series(self.db, other), [])
        set_placement(self.db, other, "series", "supernatural", Placement(folderId=None))
        self.assertFalse(list_series(self.db, other)[0]["hidden"])

    def test_legacy_cache_and_missing_translations(self):
        context = "I'm done."
        key = hashlib.sha256(context.lower().encode()).hexdigest()
        result = {"translation": "готов", "context_translation": "Я готов."}
        self.db.execute("""
            INSERT INTO ai_phrase_cache(expression_norm, context_hash, target_language, result)
            VALUES ('done', %s, 'ru', %s::jsonb)
        """, (key, json.dumps(result)))
        database = SimpleNamespace(connection=lambda: nullcontext(self.db))
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(database=database)))
        with patch("backend.ai._ai_settings", side_effect=AssertionError("Should use cached translation")):
            response = _analyze_sync(request, AnalyzeRequest(word="Done", context=context))
        self.assertTrue(response["cached"])
        self.assertEqual(response["translation"], "готов")

        word = dict(word="done", sourceId="manual:cards", title="Cards", time=0,
                    context="I'm   done.", groupId="favorites")
        snapshot = Snapshot(groups=[dict(id="favorites", name="Favorites")], words=[
            dict(word, id="missing"), dict(word, id="edited", translationTerm="закончил"),
            dict(word, id="different", context="Well done!"),
        ])
        write_snapshot(self.db, self.owner, snapshot)
        migration = Path(__file__).resolve().parents[1] / "backend/migrations/010_restore_cached_translations.sql"
        for _ in range(2):
            self.db.execute(migration.read_text(encoding="utf-8"))
        words = read_snapshot(self.db, self.owner)["words"]
        self.assertEqual(words[0]["translationTerm"], "готов")
        self.assertEqual(words[0]["translation"], "Я готов.")
        self.assertEqual(words[1]["translationTerm"], "закончил")
        self.assertNotIn("translationTerm", words[2])
        row = self.db.execute("SELECT collections_revision FROM users WHERE id=%s", (self.owner,)).fetchone()
        self.assertEqual(row["collections_revision"], 1)
        # Old clients omit new fields. Explicitly clearing one must still be possible.
        write_snapshot(self.db, self.owner, snapshot)
        self.assertEqual(read_snapshot(self.db, self.owner)["words"][0]["translationTerm"], "готов")
        snapshot.words[0].translationTerm = ""
        write_snapshot(self.db, self.owner, snapshot)
        self.assertFalse(read_snapshot(self.db, self.owner)["words"][0]["translationTerm"])

    def test_bookmarks_for_both_kinds_of_video(self):
        upload = uuid4().hex
        self.db.execute("""
            INSERT INTO videos (owner_id, source_key, title, video_type, processing_status)
            VALUES (%s, %s, 'Example', 'upload', 'ready')
        """, (self.owner, upload))
        self.assertTrue(set_bookmark(self.db, self.owner, upload, True, private=True))
        self.assertTrue(set_bookmark(self.db, self.owner, "titanic", True))
        self.assertEqual({v["slug"] for v in read_bookmarks(self.db, self.owner)}, {upload, "titanic"})
        self.assertTrue(set_bookmark(self.db, self.owner, upload, False, private=True))
        self.assertEqual([v["slug"] for v in read_bookmarks(self.db, self.owner)], ["titanic"])
