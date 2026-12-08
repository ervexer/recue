INSERT INTO difficulty_levels (code, sort_order)
VALUES ('A1', 1), ('A2', 2), ('B1', 3), ('B2', 4), ('C1', 5), ('C2', 6);

INSERT INTO subtitle_languages (code, name)
VALUES ('en', 'English'), ('ru', 'Russian');

INSERT INTO genres (name)
VALUES ('Romantic drama'), ('Psychological thriller'), ('Sci-fi thriller'),
    ('Sci-fi adventure'), ('Crime thriller'), ('Animation / Adventure'), ('Fantasy / Horror'),
    ('Drama'), ('Romance'), ('Mystery'), ('Thriller'), ('Action'), ('Sci-fi'), ('Adventure'),
    ('Crime'), ('Animation'), ('Fantasy'), ('Horror'), ('Biography'), ('Comedy'),
    ('Coming-of-age'), ('Documentary'), ('Family'), ('Film noir'), ('Historical drama'),
    ('Musical'), ('Romantic comedy'), ('Sports'), ('Survival'), ('War'), ('Western');

INSERT INTO videos (source_key, title, video_type)
VALUES ('titanic', 'Titanic', 'film'),
    ('shutter-island', 'Shutter Island', 'film'),
    ('inception', 'Inception', 'film'),
    ('interstellar', 'Interstellar', 'film'),
    ('the-dark-knight', 'The Dark Knight', 'film'),
    ('gravity-falls', 'Gravity Falls', 'series'),
    ('supernatural', 'Supernatural', 'series');

INSERT INTO catalog_entries (
    video_id, genre_id, level_id, cover_url, release_year, release_end_year, seasons,
    sort_order, publication_status
)
SELECT v.id, g.id, l.id, 'assets/' || fixture.source_key || '.jpg', fixture.release_year,
    fixture.release_end_year, fixture.seasons, fixture.sort_order, 'published'
FROM (
    VALUES ('titanic', 'Romantic drama', 'B1', 1997, NULL, NULL, 1),
        ('shutter-island', 'Psychological thriller', 'B2', 2010, NULL, NULL, 2),
        ('inception', 'Sci-fi thriller', 'C1', 2010, NULL, NULL, 3),
        ('interstellar', 'Sci-fi adventure', 'B2', 2014, NULL, NULL, 4),
        ('the-dark-knight', 'Crime thriller', 'C1', 2008, NULL, NULL, 5),
        ('gravity-falls', 'Animation / Adventure', 'B1', 2012, 2016, 2, 6),
        ('supernatural', 'Fantasy / Horror', 'B2', 2005, 2020, 15, 7)
) AS fixture (source_key, genre, difficulty, release_year, release_end_year, seasons, sort_order)
JOIN videos v ON v.owner_id IS NULL AND v.source_key = fixture.source_key
JOIN genres g ON g.name = fixture.genre
JOIN difficulty_levels l ON l.code = fixture.difficulty;

INSERT INTO catalog_entry_genres (catalog_entry_id, genre_id)
SELECT c.id, g.id
FROM (
    VALUES ('titanic', 'Drama'), ('titanic', 'Romance'),
        ('shutter-island', 'Mystery'), ('shutter-island', 'Thriller'),
        ('inception', 'Action'), ('inception', 'Sci-fi'), ('inception', 'Thriller'),
        ('interstellar', 'Adventure'), ('interstellar', 'Drama'), ('interstellar', 'Sci-fi'),
        ('the-dark-knight', 'Action'), ('the-dark-knight', 'Crime'), ('the-dark-knight', 'Thriller'),
        ('gravity-falls', 'Animation'), ('gravity-falls', 'Adventure'),
        ('supernatural', 'Fantasy'), ('supernatural', 'Horror')
) AS tag (source_key, genre_name)
JOIN videos v ON v.owner_id IS NULL AND v.source_key = tag.source_key
JOIN catalog_entries c ON c.video_id = v.id
JOIN genres g ON g.name = tag.genre_name;
