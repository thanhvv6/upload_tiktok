/**
 * Where a successfully-posted video's file goes after upload, and how that
 * archive follows a profile's group.
 *
 * Layout: old_videos/<group>/<profile>/<date>, or old_videos/<profile>/<date>
 * with no group -- mirrors profile-folder.js's uploads/<group>/<profile>.
 */

import fs from 'fs';
import path from 'path';
import { mergeMoveFolder } from './profile-folder.js';

// Tên kênh/nhóm đi thẳng vào đường dẫn nên phải chặn ký tự tách thư mục: một
// cái tên có dấu "/" sẽ khiến file rơi ra ngoài kho thay vì tạo thư mục con.
function safeFolderName(name) {
    const cleaned = String(name || '').replace(/[/\\]/g, '_').trim();
    return cleaned === '' || cleaned === '.' || cleaned === '..' ? 'unknown' : cleaned;
}

function profileArchiveFolder(archiveRoot, groupName, profileName) {
    return groupName
        ? path.join(archiveRoot, safeFolderName(groupName), safeFolderName(profileName))
        : path.join(archiveRoot, safeFolderName(profileName));
}

export function archiveFolderForProfile(archiveRoot, groupName, profileName, when = new Date()) {
    const day = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`;
    return path.join(profileArchiveFolder(archiveRoot, groupName, profileName), day);
}

/**
 * Move an uploaded video file into the archive, returning its final path.
 * Same-named files are never overwritten -- a numeric suffix is added
 * instead, since a name collision in the archive is still a real posted
 * video.
 */
export function archiveUploadedVideo(videoPath, archiveRoot, groupName, profileName) {
    const destDir = archiveFolderForProfile(archiveRoot, groupName, profileName);
    fs.mkdirSync(destDir, { recursive: true });

    const ext = path.extname(videoPath);
    const base = path.basename(videoPath, ext);
    let dest = path.join(destDir, `${base}${ext}`);
    for (let n = 2; fs.existsSync(dest); n++) {
        dest = path.join(destDir, `${base}_${n}${ext}`);
    }

    try {
        fs.renameSync(videoPath, dest);
    } catch (err) {
        // The archive can sit on a different disk than the video folder, and
        // rename(2) does not cross that boundary; copy then delete is the
        // only way across.
        if (err.code !== 'EXDEV') throw err;
        fs.copyFileSync(videoPath, dest);
        fs.unlinkSync(videoPath);
    }
    return dest;
}

/**
 * One-time (idempotent) migration for profiles archived before group nesting
 * existed: a profile that now belongs to a group but still has videos sitting
 * at the old flat old_videos/<profile> path gets that whole folder moved
 * under old_videos/<group>/<profile>. Safe to call on every startup -- once a
 * profile's legacy folder is gone, it is skipped.
 *
 * @returns {number} profiles migrated
 */
export function migrateProfileArchivesToGroupFolders(db, archiveRoot) {
    const rows = db
        .prepare(
            `SELECT p.name AS profileName, g.name AS groupName
             FROM profiles p JOIN groups g ON g.id = p.group_id`
        )
        .all();

    let migrated = 0;
    for (const { profileName, groupName } of rows) {
        const legacy = path.join(archiveRoot, safeFolderName(profileName));
        if (!fs.existsSync(legacy)) continue;

        const dest = path.join(archiveRoot, safeFolderName(groupName), safeFolderName(profileName));
        if (dest === legacy) continue;

        mergeMoveFolder(legacy, dest);
        migrated++;
    }
    return migrated;
}

/**
 * Follow a profile's already-archived videos when its group changes:
 * old_videos/<old group>/<profile> -> old_videos/<new group>/<profile> (either
 * side may be the flat, group-less layout). Without this, PATCHing a
 * profile's group_id only moves its pending uploads/ folder (see
 * profile-folder.js) and leaves everything already archived behind under the
 * old group.
 *
 * A profile with nothing archived yet is left alone -- unlike mergeMoveFolder,
 * this never creates an empty destination folder for it.
 *
 * @returns {{moved: boolean, overwritten: number}}
 */
export function moveProfileArchiveOnGroupChange(archiveRoot, oldGroupName, newGroupName, profileName) {
    const src = profileArchiveFolder(archiveRoot, oldGroupName, profileName);
    const dest = profileArchiveFolder(archiveRoot, newGroupName, profileName);
    if (src === dest || !fs.existsSync(src)) {
        return { moved: false, overwritten: 0 };
    }
    return mergeMoveFolder(src, dest);
}
