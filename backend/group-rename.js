/**
 * Renaming a group touches several places that can disagree: the `groups` row,
 * every profile's `video_folder`, the group's folder under uploads/, and
 * (when the caller has one) its old-video archive folder. This module keeps
 * them in step -- the DB half runs in one transaction, and any folder already
 * renamed is undone by hand if that transaction fails.
 */

import fs from 'fs';
import path from 'path';
import {
    getGroupById,
    renameGroup,
    normalizeGroupName,
    assertGroupNameAvailable
} from './group-store.js';
import { mergeMoveFolder } from './profile-folder.js';

const createRenameError = (message, status) => {
    const error = new Error(message);
    error.status = status;
    return error;
};

/**
 * @param {object} params
 * @param {string} [params.archiveRoot] - Root of the old-video archive. When
 *   given, old_videos/<old name> is renamed to old_videos/<new name> too;
 *   omit it to leave the archive untouched (e.g. in callers/tests that don't
 *   care about it).
 * @returns {{unchanged: boolean, name: string, folderRenamed: boolean, archiveRenamed: boolean, updatedProfiles: number}}
 */
export function renameGroupWithFolder(db, { id, name, uploadsDir, archiveRoot = null }) {
    const current = getGroupById(db, id);
    if (!current) {
        throw createRenameError('Group not found', 404);
    }

    const newName = normalizeGroupName(name);
    if (newName === current.name) {
        return {
            unchanged: true,
            name: newName,
            folderRenamed: false,
            archiveRenamed: false,
            updatedProfiles: 0
        };
    }
    assertGroupNameAvailable(db, newName, id);

    const oldFolder = path.join(uploadsDir, current.name);
    const newFolder = path.join(uploadsDir, newName);
    if (fs.existsSync(newFolder)) {
        throw createRenameError('Target folder already exists', 400);
    }

    const oldArchiveFolder = archiveRoot ? path.join(archiveRoot, current.name) : null;
    const newArchiveFolder = archiveRoot ? path.join(archiveRoot, newName) : null;
    if (newArchiveFolder && fs.existsSync(newArchiveFolder)) {
        throw createRenameError('Target archive folder already exists', 400);
    }

    // A group with no imported profiles has no folder yet -- renaming it is a
    // DB-only operation, not an error.
    let folderRenamed = false;
    if (fs.existsSync(oldFolder)) {
        try {
            fs.renameSync(oldFolder, newFolder);
            folderRenamed = true;
            console.log(
                `Renamed group folder from ${current.name} to ${newName}`
            );
        } catch (err) {
            console.error('Rename group folder error:', err);
            throw createRenameError('Failed to rename group folder', 500);
        }
    }

    // A group with nothing archived yet has no old-video folder either --
    // just as fine to skip as the uploads/ case above.
    let archiveRenamed = false;
    if (oldArchiveFolder && fs.existsSync(oldArchiveFolder)) {
        try {
            // mergeMoveFolder rather than a plain renameSync: the archive can
            // sit on a different disk than uploads/, where rename(2) fails
            // outright. The pre-check above guarantees newArchiveFolder does
            // not exist yet, so this always ends up a plain move, never an
            // actual merge.
            mergeMoveFolder(oldArchiveFolder, newArchiveFolder);
            archiveRenamed = true;
            console.log(
                `Renamed group archive folder from ${current.name} to ${newName}`
            );
        } catch (err) {
            if (folderRenamed) {
                try {
                    fs.renameSync(newFolder, oldFolder);
                } catch (rollbackErr) {
                    console.error('Rollback group folder rename failed:', rollbackErr);
                }
            }
            console.error('Rename group archive folder error:', err);
            throw createRenameError('Failed to rename group archive folder', 500);
        }
    }

    const oldPrefix = oldFolder + path.sep;
    const newPrefix = newFolder + path.sep;

    // One transaction: without it, a failure partway through the profile loop
    // would leave the group renamed and some profiles pointing at a folder the
    // rollback below has just moved back to its old name.
    const applyDbRename = db.transaction(() => {
        renameGroup(db, { id, name: newName });

        const profiles = db
            .prepare('SELECT id, video_folder FROM profiles WHERE group_id = ?')
            .all(id);
        const updateFolder = db.prepare(
            'UPDATE profiles SET video_folder = ? WHERE id = ?'
        );
        let updatedCount = 0;
        for (const row of profiles) {
            if (row.video_folder && row.video_folder.startsWith(oldPrefix)) {
                updateFolder.run(
                    newPrefix + row.video_folder.slice(oldPrefix.length),
                    row.id
                );
                updatedCount++;
            }
        }
        return updatedCount;
    });

    let updatedProfiles = 0;
    try {
        updatedProfiles = applyDbRename();
    } catch (err) {
        if (folderRenamed) {
            try {
                fs.renameSync(newFolder, oldFolder);
            } catch (rollbackErr) {
                console.error(
                    'Rollback group folder rename failed:',
                    rollbackErr
                );
            }
        }
        if (archiveRenamed) {
            try {
                mergeMoveFolder(newArchiveFolder, oldArchiveFolder);
            } catch (rollbackErr) {
                console.error(
                    'Rollback group archive folder rename failed:',
                    rollbackErr
                );
            }
        }
        console.error('Rename group DB error:', err);
        if (!err.status) err.status = 500;
        throw err;
    }

    console.log(
        `Updated video_folder for ${updatedProfiles} profiles of group ${newName}`
    );

    return {
        unchanged: false,
        name: newName,
        folderRenamed,
        archiveRenamed,
        updatedProfiles
    };
}
