from typing import Annotated, Self
from uuid import UUID

from fastapi import HTTPException

from psycopg import Connection
from pydantic import BaseModel, Field, model_validator

FAVORITES = "favorites"
MAX_REVISION = 2147483647


class Group(BaseModel):
    id: str
    name: str
    source: str = ""


class Word(BaseModel):
    id: str
    groupId: str
    sourceId: str
    title: str
    word: str
    context: str = ""
    transcription: str = ""
    examples: str = ""
    translation: str = ""
    translationTerm: Annotated[str, Field(max_length=160)] = ""
    time: Annotated[float, Field(strict=True, ge=0, le=1e12, allow_inf_nan=False)]


class Snapshot(BaseModel):
    groups: list[Group]
    words: list[Word]

    @model_validator(mode="after")
    def check_membership(self) -> Self:
        group_ids = {group.id for group in self.groups}
        if FAVORITES not in group_ids or len(group_ids) != len(self.groups):
            raise ValueError("The collection list needs a unique Favorites group and unique IDs.")
        if len({word.id for word in self.words}) != len(self.words):
            raise ValueError("Word IDs must be unique.")
        if any(word.groupId not in group_ids for word in self.words):
            raise ValueError("Each word must belong to a collection.")
        strings = (
            value for entry in [*self.groups, *self.words]
            for value in entry.model_dump().values() if isinstance(value, str)
        )
        for value in strings:
            if "\x00" in value:
                raise ValueError("Text cannot contain a null byte.")
            value.encode("utf-8")
        return self


class Update(BaseModel):
    revision: Annotated[int, Field(strict=True, ge=0, lt=MAX_REVISION)]
    collections: Snapshot


def read_snapshot(connection: Connection, user_id: int) -> dict:
    groups = connection.execute("""
        SELECT client_id AS id, title AS name, source_key AS source
        FROM word_collections WHERE user_id = %s ORDER BY sort_order, id
    """, (user_id,)).fetchall()
    words = connection.execute("""
        SELECT card.client_id AS id, COALESCE(folder.client_id, 'favorites') AS "groupId",
            card.source_key AS "sourceId", card.source_title AS title, card.expression AS word,
            card.transcription, card.examples, card.translation, card.translated_expression AS "translationTerm", card.source_text AS context, card.source_ms::float8 / 1000 AS time
        FROM vocabulary_cards card
        LEFT JOIN collection_items item ON item.card_id = card.id AND item.is_primary
        LEFT JOIN word_collections folder ON folder.id = item.collection_id
        WHERE card.user_id = %s AND card.archived_at IS NULL
        ORDER BY card.sort_order, card.id
    """, (user_id,)).fetchall()
    return {
        "groups": [{key: value for key, value in row.items() if value is not None} for row in groups],
        "words": [{key: value for key, value in row.items() if value is not None} for row in words],
    }


def resolve_videos(connection: Connection, user_id: int, words: list[Word]) -> dict[str, int]:
    sources = {word.sourceId: word.title for word in words}
    if not sources:
        return {}
    catalog_keys = [key[6:] for key in sources if key.startswith("title:")]
    catalog = connection.execute("""
        SELECT DISTINCT ON (lower(title)) lower(title) AS title, id
        FROM videos WHERE owner_id IS NULL AND lower(title) = ANY(%s::text[])
        ORDER BY lower(title), id
    """, (catalog_keys,)).fetchall()
    catalog_by_title = {row["title"]: row["id"] for row in catalog}
    resolved = {
        key: catalog_by_title[key[6:]] for key in sources
        if key.startswith("title:") and key[6:] in catalog_by_title
    }
    slugs = [key[8:] for key in sources if key.startswith("catalog:")]
    if slugs:
        rows = connection.execute("""
            SELECT source_key, id FROM videos WHERE owner_id IS NULL AND source_key = ANY(%s::text[])
        """, (slugs,)).fetchall()
        resolved.update({"catalog:" + row["source_key"]: row["id"] for row in rows})
    owned = {key: title for key, title in sources.items() if key not in resolved}
    if owned:
        with connection.cursor() as cursor:
            cursor.executemany("""
                INSERT INTO videos (owner_id, source_key, title, video_type)
                VALUES (%s, %s, %s, 'upload') ON CONFLICT (owner_id, source_key) DO NOTHING
            """, [(user_id, key, title[:255]) for key, title in owned.items()])
        rows = connection.execute("""
            SELECT source_key, id FROM videos WHERE owner_id = %s AND source_key = ANY(%s::text[])
        """, (user_id, list(owned))).fetchall()
        resolved.update({row["source_key"]: row["id"] for row in rows})
    return resolved


def write_snapshot(connection: Connection, user_id: int, snapshot: Snapshot) -> None:
    videos = resolve_videos(connection, user_id, snapshot.words)
    with connection.cursor() as cursor:
        cursor.executemany("""
            INSERT INTO word_collections (user_id, client_id, title, source_key, sort_order)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (user_id, client_id) DO UPDATE SET
                title = excluded.title, source_key = excluded.source_key, sort_order = excluded.sort_order
        """, [
            (user_id, group.id, group.name, group.source if "source" in group.model_fields_set else None, position)
            for position, group in enumerate(snapshot.groups)
        ])
        cursor.executemany("""
            INSERT INTO vocabulary_cards (
                user_id, video_id, client_id, source_key, source_title, expression, translation,
                transcription, examples, translated_expression, source_text, source_ms, sort_order
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (user_id, client_id) DO UPDATE SET video_id = excluded.video_id,
                source_key = excluded.source_key, source_title = excluded.source_title,
                expression = excluded.expression,
                translation = COALESCE(excluded.translation,
                    CASE WHEN vocabulary_cards.source_text = excluded.source_text THEN vocabulary_cards.translation END),
                transcription = COALESCE(excluded.transcription,
                    CASE WHEN lower(vocabulary_cards.expression) = lower(excluded.expression) THEN vocabulary_cards.transcription END),
                examples = COALESCE(excluded.examples,
                    CASE WHEN lower(vocabulary_cards.expression) = lower(excluded.expression) THEN vocabulary_cards.examples END),
                translated_expression = COALESCE(excluded.translated_expression,
                    CASE WHEN lower(vocabulary_cards.expression) = lower(excluded.expression) THEN vocabulary_cards.translated_expression END),
                source_text = excluded.source_text, source_ms = excluded.source_ms,
                sort_order = excluded.sort_order, archived_at = NULL
        """, [
            (user_id, videos[word.sourceId], word.id, word.sourceId, word.title, word.word,
             word.translation if "translation" in word.model_fields_set else None,
             word.transcription if "transcription" in word.model_fields_set else None,
             word.examples if "examples" in word.model_fields_set else None,
             word.translationTerm if "translationTerm" in word.model_fields_set else None,
             word.context, round(word.time * 1000), position)
            for position, word in enumerate(snapshot.words)
        ])

    connection.execute("""
        DELETE FROM word_collections WHERE user_id = %s AND NOT (client_id = ANY(%s::text[]))
    """, (user_id, [group.id for group in snapshot.groups]))
    connection.execute("""
        UPDATE vocabulary_cards SET archived_at = now()
        WHERE user_id = %s AND archived_at IS NULL AND NOT (client_id = ANY(%s::text[]))
    """, (user_id, [word.id for word in snapshot.words]))

    groups = connection.execute("SELECT client_id, id FROM word_collections WHERE user_id = %s", (user_id,))
    group_ids = {group["client_id"]: group["id"] for group in groups}
    cards = connection.execute("""
        SELECT client_id, id FROM vocabulary_cards WHERE user_id = %s AND archived_at IS NULL
    """, (user_id,))
    card_ids = {card["client_id"]: card["id"] for card in cards}
    desired = {(group_ids[word.groupId], card_ids[word.id]) for word in snapshot.words}
    rows = connection.execute("""
        SELECT collection_id, card_id FROM collection_items WHERE user_id = %s AND is_primary
    """, (user_id,))
    current = {(row["collection_id"], row["card_id"]) for row in rows}

    with connection.cursor() as cursor:
        cursor.executemany("""
            DELETE FROM collection_items WHERE user_id = %s AND collection_id = %s AND card_id = %s
        """, [(user_id, group_id, card_id) for group_id, card_id in current - desired])
        cursor.executemany("""
            INSERT INTO collection_items (user_id, collection_id, card_id, is_primary)
            VALUES (%s, %s, %s, true)
            ON CONFLICT (collection_id, card_id) DO UPDATE SET is_primary = true
        """, [(user_id, group_id, card_id) for group_id, card_id in desired - current])


def browser_profile(connection: Connection, browser_id: UUID) -> dict:
    connection.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (str(browser_id),))
    profile = connection.execute("""
        SELECT u.id AS user_id, u.collections_revision AS revision, session.claimed_at
        FROM browser_sessions session JOIN users u ON u.id = session.user_id
        WHERE session.id = %s FOR UPDATE OF u
    """, (browser_id,)).fetchone()
    if profile and profile["claimed_at"] is not None:
        raise HTTPException(401, "This browser session has been claimed. Start a new guest session.")
    if profile is None:
        profile = connection.execute("""
            INSERT INTO users DEFAULT VALUES RETURNING id AS user_id, collections_revision AS revision
        """).fetchone()
        connection.execute("INSERT INTO browser_sessions (id, user_id) VALUES (%s, %s)",
                           (browser_id, profile["user_id"]))

    if profile["revision"] == 0 and connection.execute(
        "SELECT to_regclass('public.recue_collections') AS legacy_table"
    ).fetchone()["legacy_table"]:
        legacy = connection.execute("""
            SELECT revision, collections FROM public.recue_collections WHERE browser_id = %s
        """, (browser_id,)).fetchone()
        if legacy:
            write_snapshot(connection, profile["user_id"], Snapshot.model_validate(legacy["collections"]))
            profile["revision"] = legacy["revision"]
            connection.execute("UPDATE users SET collections_revision = %s WHERE id = %s",
                               (profile["revision"], profile["user_id"]))
    return profile


def sync_collections(connection: Connection, profile: dict, update: Update | None = None) -> tuple[int, dict]:
    user_id, revision = profile["user_id"], profile["revision"]
    if update is not None and update.revision == revision:
        write_snapshot(connection, user_id, update.collections)
        connection.execute("UPDATE users SET collections_revision = collections_revision + 1 WHERE id = %s",
                           (user_id,))
        return 200, {"revision": revision + 1}

    snapshot = read_snapshot(connection, user_id) if revision else None
    return (409 if update is not None else 200), {"revision": revision, "collections": snapshot}
