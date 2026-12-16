CREATE TABLE upload_folders (
    owner_id bigint NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    id uuid NOT NULL,
    parent_id uuid,
    name varchar(80) NOT NULL,
    description varchar(240) NOT NULL DEFAULT '',
    level varchar(8) REFERENCES difficulty_levels (code),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id, id),
    FOREIGN KEY (owner_id, parent_id) REFERENCES upload_folders (owner_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX upload_folder_names ON upload_folders
    (owner_id, COALESCE(parent_id::text, ''), lower(name));
ALTER TABLE videos ADD COLUMN folder_id uuid,
    ADD FOREIGN KEY (owner_id, folder_id) REFERENCES upload_folders (owner_id, id);
CREATE INDEX upload_folder_contents ON videos (owner_id, folder_id) WHERE folder_id IS NOT NULL;
