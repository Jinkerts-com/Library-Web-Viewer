import type { Database } from "bun:sqlite";

/**
 * Creates/migrates the `items` table. Additive only: safe to run against an
 * existing installation. Has no knowledge of where the database lives.
 */
export function ensureSchema(db: Database, log: (msg: string) => void = () => { }) {
    db.run(`CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      name TEXT,
      ext TEXT,
      size INTEGER,
      modificationTime INTEGER,
      btime INTEGER,
      width INTEGER,
      height INTEGER,
      tags TEXT,
      folders TEXT,
      description TEXT,
      palettes TEXT,
      star INTEGER,
      duration REAL,
      isDeleted INTEGER,
      last_scanned INTEGER,
      meta_mtime INTEGER,
      meta_size INTEGER
    )`);

    try {
        db.run("ALTER TABLE items ADD COLUMN description TEXT");
        log("Migration: Added 'description' column.");
    } catch (e) {
    }

    try {
        db.run("ALTER TABLE items ADD COLUMN palettes TEXT");
        log("Migration: Added 'palettes' column.");
    } catch (e) {
    }

    // Columns that back sorting options; when any is newly added, existing
    // rows lack values, so reset last_scanned to force a full re-scan
    let needsRescan = false;
    for (const colDef of ["btime INTEGER", "star INTEGER", "duration REAL", "isDeleted INTEGER"]) {
        try {
            db.run(`ALTER TABLE items ADD COLUMN ${colDef}`);
            log(`Migration: Added '${colDef.split(' ')[0]}' column.`);
            needsRescan = true;
        } catch (e) {
        }
    }
    if (needsRescan) {
        db.run("UPDATE items SET last_scanned = 0");
        console.log("Schema updated with new sort columns; items will be refreshed on next scan.");
    }

    // metadata.json mtime/size as last indexed (change detection). Existing rows stay NULL,
    // which the next scan treats as "re-read", so no last_scanned reset is needed.
    for (const column of ["meta_mtime", "meta_size"]) {
        try {
            db.run(`ALTER TABLE items ADD COLUMN ${column} INTEGER`);
            log(`Migration: Added '${column}' column.`);
        } catch (e) {
        }
    }

    // Read by the derived-index triggers below, so they must exist on any legacy table
    for (const column of ["tags", "folders"]) {
        try {
            db.run(`ALTER TABLE items ADD COLUMN ${column} TEXT`);
            log(`Migration: Added '${column}' column.`);
        } catch (e) {
        }
    }

    db.run(`CREATE INDEX IF NOT EXISTS idx_mod_time ON items(modificationTime)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_btime ON items(btime)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_name ON items(name)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_items_name_nocase ON items(name COLLATE NOCASE)`);
    // Nothing queries by description alone (search goes through items_fts)
    db.run(`DROP INDEX IF EXISTS idx_description`);
    ensureDerivedIndexes(db, log);
    log("Indices ensured.");
}

/** Elements of a JSON-array column; anything else (NULL, malformed, non-array) yields no rows. */
function jsonElements(column: string): string {
    return `json_each(CASE WHEN json_valid(${column}) THEN (CASE WHEN json_type(${column}) = 'array' THEN ${column} END) END)`;
}

/** Drops every derived row of the item being replaced or removed. */
function removeDerived(id: string): string {
    return `DELETE FROM items_fts WHERE rowid = (SELECT docid FROM items_fts_ids WHERE item_id = ${id});
        DELETE FROM items_fts_ids WHERE item_id = ${id};
        DELETE FROM item_tags WHERE item_id = ${id};
        DELETE FROM item_folders WHERE item_id = ${id};`;
}

// DISTINCT rather than OR IGNORE: the outer statement's conflict policy overrides a trigger's.
const ADD_NEW_DERIVED = `INSERT INTO items_fts_ids (item_id) SELECT new.id WHERE new.id IS NOT NULL;
        INSERT INTO items_fts (rowid, item_id, name, annotation, tags)
            SELECT docid, item_id, new.name, new.description, new.tags FROM items_fts_ids WHERE item_id = new.id;
        INSERT INTO item_tags (item_id, tag)
            SELECT DISTINCT new.id, value FROM ${jsonElements('new.tags')} WHERE type = 'text' AND new.id IS NOT NULL;
        INSERT INTO item_folders (item_id, folder_id)
            SELECT DISTINCT new.id, value FROM ${jsonElements('new.folders')} WHERE type = 'text' AND new.id IS NOT NULL;`;

/**
 * Tag/folder membership and full-text tables derived from `items`. Triggers keep
 * them in step with every writer; rows that predate them are backfilled here.
 * One transaction, so a crash can never leave tables without their triggers.
 */
function ensureDerivedIndexes(db: Database, log: (msg: string) => void) {
    db.run("BEGIN IMMEDIATE");
    try {
        db.run(`CREATE TABLE IF NOT EXISTS item_tags (item_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (item_id, tag))`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_item_tags_tag ON item_tags(tag, item_id)`);
        db.run(`CREATE TABLE IF NOT EXISTS item_folders (item_id TEXT NOT NULL, folder_id TEXT NOT NULL, PRIMARY KEY (item_id, folder_id))`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_item_folders_folder ON item_folders(folder_id, item_id)`);
        // item_id -> FTS rowid: FTS5 can only delete efficiently by rowid, and items' implicit rowid is not VACUUM-stable.
        db.run(`CREATE TABLE IF NOT EXISTS items_fts_ids (docid INTEGER PRIMARY KEY, item_id TEXT NOT NULL UNIQUE)`);
        // Trigram keeps substring semantics, so it can narrow LIKE '%term%' without losing matches.
        db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(item_id UNINDEXED, name, annotation, tags, tokenize = 'trigram')`);

        db.run(`CREATE TRIGGER IF NOT EXISTS items_derived_insert AFTER INSERT ON items BEGIN
        ${removeDerived('new.id')}
        ${ADD_NEW_DERIVED}
        END`);
        // Not fired by scan bookkeeping (last_scanned), which touches every unchanged item.
        db.run(`CREATE TRIGGER IF NOT EXISTS items_derived_update AFTER UPDATE OF id, name, tags, folders, description ON items
        WHEN old.id IS NOT new.id OR old.name IS NOT new.name OR old.tags IS NOT new.tags
            OR old.folders IS NOT new.folders OR old.description IS NOT new.description
        BEGIN
        ${removeDerived('old.id')}
        ${ADD_NEW_DERIVED}
        END`);
        db.run(`CREATE TRIGGER IF NOT EXISTS items_derived_delete AFTER DELETE ON items BEGIN
        ${removeDerived('old.id')}
        END`);

        backfillDerivedIndexes(db, log);
        db.run("COMMIT");
    } catch (error) {
        try { db.run("ROLLBACK"); } catch (e) { }
        throw error;
    }
}

/** Indexes items without an items_fts_ids entry (databases created before the derived tables). */
function backfillDerivedIndexes(db: Database, log: (msg: string) => void) {
    const { last } = db.query("SELECT COALESCE(MAX(docid), 0) AS last FROM items_fts_ids").get() as { last: number };
    db.run(`INSERT INTO items_fts_ids (item_id)
        SELECT id FROM items WHERE id IS NOT NULL AND id NOT IN (SELECT item_id FROM items_fts_ids)`);
    const added = db.query("SELECT 1 FROM items_fts_ids WHERE docid > ? LIMIT 1").get(last);
    if (!added) return;

    const fresh = `FROM items JOIN items_fts_ids AS m ON m.item_id = items.id`;
    db.run(`INSERT INTO items_fts (rowid, item_id, name, annotation, tags)
        SELECT m.docid, items.id, items.name, items.description, items.tags ${fresh} WHERE m.docid > ?`, [last]);
    db.run(`INSERT OR IGNORE INTO item_tags (item_id, tag)
        SELECT items.id, je.value ${fresh}, ${jsonElements('items.tags')} AS je WHERE m.docid > ? AND je.type = 'text'`, [last]);
    db.run(`INSERT OR IGNORE INTO item_folders (item_id, folder_id)
        SELECT items.id, je.value ${fresh}, ${jsonElements('items.folders')} AS je WHERE m.docid > ? AND je.type = 'text'`, [last]);
    log("Migration: Backfilled tag, folder and search indexes.");
}
