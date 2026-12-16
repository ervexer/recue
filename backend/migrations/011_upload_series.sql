-- Series in My uploads are catalog entries. Only their placement is personal.
CREATE TABLE upload_series (
    owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    video_id bigint NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    folder_id uuid,
    hidden boolean NOT NULL DEFAULT false,
    PRIMARY KEY (owner_id, video_id),
    FOREIGN KEY (owner_id, folder_id) REFERENCES upload_folders(owner_id, id),
    CHECK (NOT hidden OR folder_id IS NULL)
);
