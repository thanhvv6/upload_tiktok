import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';

import { initGroupSchema, createGroup } from '../group-store.js';
import {
    archiveFolderForProfile,
    archiveUploadedVideo,
    migrateProfileArchivesToGroupFolders,
    moveProfileArchiveOnGroupChange
} from '../archive-folder.js';

const makeDb = () => {
    const db = new Database(':memory:');
    initGroupSchema(db);
    db.exec(`
        CREATE TABLE profiles (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            group_id TEXT
        );
    `);
    return db;
};

const makeTmpDir = (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-folder-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
};

const writeFile = (filePath, content) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
};

const addProfile = (db, { id, name, groupId = null }) =>
    db
        .prepare('INSERT INTO profiles (id, name, group_id) VALUES (?, ?, ?)')
        .run(id, name, groupId);

const DAY = new Date(2026, 0, 5); // stable "day" segment for assertions

// --- archiveFolderForProfile ------------------------------------------------

test('archiveFolderForProfile nests the profile under its group and the day', () => {
    assert.equal(
        archiveFolderForProfile('/old_videos', 'check1', 'user1', DAY),
        path.join('/old_videos', 'check1', 'user1', '2026-01-05')
    );
});

test('archiveFolderForProfile puts an ungrouped profile straight under the root', () => {
    const expected = path.join('/old_videos', 'user1', '2026-01-05');
    assert.equal(archiveFolderForProfile('/old_videos', null, 'user1', DAY), expected);
    assert.equal(archiveFolderForProfile('/old_videos', '', 'user1', DAY), expected);
    assert.equal(archiveFolderForProfile('/old_videos', undefined, 'user1', DAY), expected);
});

test('archiveFolderForProfile sanitizes a group or profile name containing a slash', () => {
    assert.equal(
        archiveFolderForProfile('/old_videos', 'a/b', 'c/d', DAY),
        path.join('/old_videos', 'a_b', 'c_d', '2026-01-05')
    );
});

// --- archiveUploadedVideo ----------------------------------------------------

test('archiveUploadedVideo moves the file under old_videos/<group>/<profile>/<day>', (t) => {
    const root = makeTmpDir(t);
    const src = path.join(root, 'incoming', 'a.mp4');
    writeFile(src, 'A');

    const dest = archiveUploadedVideo(src, path.join(root, 'old_videos'), 'check1', 'user1');

    assert.equal(fs.existsSync(src), false);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'A');
    assert.equal(path.dirname(dest), archiveFolderForProfile(path.join(root, 'old_videos'), 'check1', 'user1'));
});

test('archiveUploadedVideo suffixes instead of overwriting a same-named archived video', (t) => {
    const root = makeTmpDir(t);
    const archiveRoot = path.join(root, 'old_videos');
    const destDir = archiveFolderForProfile(archiveRoot, 'check1', 'user1');
    writeFile(path.join(destDir, 'a.mp4'), 'FIRST');
    const src = path.join(root, 'incoming', 'a.mp4');
    writeFile(src, 'SECOND');

    const dest = archiveUploadedVideo(src, archiveRoot, 'check1', 'user1');

    assert.equal(dest, path.join(destDir, 'a_2.mp4'));
    assert.equal(fs.readFileSync(path.join(destDir, 'a.mp4'), 'utf8'), 'FIRST');
    assert.equal(fs.readFileSync(dest, 'utf8'), 'SECOND');
});

// --- migrateProfileArchivesToGroupFolders ------------------------------------

test('migrates a grouped profile\'s legacy flat archive under old_videos/<group>/<profile>', (t) => {
    const db = makeDb();
    const archiveRoot = makeTmpDir(t);
    createGroup(db, { id: 'g-1', name: 'check1' });
    addProfile(db, { id: 'p-1', name: 'user1', groupId: 'g-1' });
    const legacy = path.join(archiveRoot, 'user1', '2026-01-01');
    writeFile(path.join(legacy, 'a.mp4'), 'A');

    const migrated = migrateProfileArchivesToGroupFolders(db, archiveRoot);

    assert.equal(migrated, 1);
    assert.equal(fs.existsSync(path.join(archiveRoot, 'user1')), false);
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'check1', 'user1', '2026-01-01', 'a.mp4'), 'utf8'),
        'A'
    );
});

test('leaves an ungrouped profile\'s archive alone', (t) => {
    const db = makeDb();
    const archiveRoot = makeTmpDir(t);
    addProfile(db, { id: 'p-1', name: 'user1', groupId: null });
    const legacy = path.join(archiveRoot, 'user1', '2026-01-01');
    writeFile(path.join(legacy, 'a.mp4'), 'A');

    const migrated = migrateProfileArchivesToGroupFolders(db, archiveRoot);

    assert.equal(migrated, 0);
    assert.equal(fs.readFileSync(path.join(legacy, 'a.mp4'), 'utf8'), 'A');
});

test('is a no-op when there is no legacy archive to migrate', (t) => {
    const db = makeDb();
    const archiveRoot = makeTmpDir(t);
    createGroup(db, { id: 'g-1', name: 'check1' });
    addProfile(db, { id: 'p-1', name: 'user1', groupId: 'g-1' });

    const migrated = migrateProfileArchivesToGroupFolders(db, archiveRoot);

    assert.equal(migrated, 0);
    assert.equal(fs.existsSync(archiveRoot), true);
});

test('running the migration twice is idempotent', (t) => {
    const db = makeDb();
    const archiveRoot = makeTmpDir(t);
    createGroup(db, { id: 'g-1', name: 'check1' });
    addProfile(db, { id: 'p-1', name: 'user1', groupId: 'g-1' });
    writeFile(path.join(archiveRoot, 'user1', '2026-01-01', 'a.mp4'), 'A');

    migrateProfileArchivesToGroupFolders(db, archiveRoot);
    const secondRun = migrateProfileArchivesToGroupFolders(db, archiveRoot);

    assert.equal(secondRun, 0);
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'check1', 'user1', '2026-01-01', 'a.mp4'), 'utf8'),
        'A'
    );
});

// --- moveProfileArchiveOnGroupChange -----------------------------------------

test('moveProfileArchiveOnGroupChange follows a profile\'s archive from one group to another', (t) => {
    const archiveRoot = makeTmpDir(t);
    writeFile(path.join(archiveRoot, 'Spam', 'user1', '2026-09-10', 'a.mp4'), 'A');

    const result = moveProfileArchiveOnGroupChange(archiveRoot, 'Spam', 'handle_official', 'user1');

    assert.equal(result.moved, true);
    assert.equal(fs.existsSync(path.join(archiveRoot, 'Spam', 'user1')), false);
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'handle_official', 'user1', '2026-09-10', 'a.mp4'), 'utf8'),
        'A'
    );
});

test('moveProfileArchiveOnGroupChange moves an ungrouped profile\'s archive under its new group', (t) => {
    const archiveRoot = makeTmpDir(t);
    writeFile(path.join(archiveRoot, 'user1', '2026-09-10', 'a.mp4'), 'A');

    moveProfileArchiveOnGroupChange(archiveRoot, null, 'handle_official', 'user1');

    assert.equal(fs.existsSync(path.join(archiveRoot, 'user1')), false);
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'handle_official', 'user1', '2026-09-10', 'a.mp4'), 'utf8'),
        'A'
    );
});

test('moveProfileArchiveOnGroupChange moves a profile\'s archive back to the flat layout when its group is cleared', (t) => {
    const archiveRoot = makeTmpDir(t);
    writeFile(path.join(archiveRoot, 'Spam', 'user1', '2026-09-10', 'a.mp4'), 'A');

    moveProfileArchiveOnGroupChange(archiveRoot, 'Spam', null, 'user1');

    assert.equal(fs.existsSync(path.join(archiveRoot, 'Spam', 'user1')), false);
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'user1', '2026-09-10', 'a.mp4'), 'utf8'),
        'A'
    );
});

test('moveProfileArchiveOnGroupChange does nothing when the profile has nothing archived yet', (t) => {
    const archiveRoot = makeTmpDir(t);

    const result = moveProfileArchiveOnGroupChange(archiveRoot, 'Spam', 'handle_official', 'user1');

    assert.equal(result.moved, false);
    // No empty folder should be created for a profile with nothing to archive.
    assert.equal(fs.existsSync(path.join(archiveRoot, 'handle_official')), false);
});

test('moveProfileArchiveOnGroupChange is a no-op when the group name is not actually changing', (t) => {
    const archiveRoot = makeTmpDir(t);
    writeFile(path.join(archiveRoot, 'Spam', 'user1', '2026-09-10', 'a.mp4'), 'A');

    const result = moveProfileArchiveOnGroupChange(archiveRoot, 'Spam', 'Spam', 'user1');

    assert.equal(result.moved, false);
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'Spam', 'user1', '2026-09-10', 'a.mp4'), 'utf8'),
        'A'
    );
});

test('moveProfileArchiveOnGroupChange merges into an existing archive at the destination', (t) => {
    const archiveRoot = makeTmpDir(t);
    writeFile(path.join(archiveRoot, 'Spam', 'user1', '2026-09-10', 'a.mp4'), 'A');
    writeFile(path.join(archiveRoot, 'handle_official', 'user1', '2026-09-05', 'b.mp4'), 'B');

    moveProfileArchiveOnGroupChange(archiveRoot, 'Spam', 'handle_official', 'user1');

    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'handle_official', 'user1', '2026-09-10', 'a.mp4'), 'utf8'),
        'A'
    );
    assert.equal(
        fs.readFileSync(path.join(archiveRoot, 'handle_official', 'user1', '2026-09-05', 'b.mp4'), 'utf8'),
        'B'
    );
});
