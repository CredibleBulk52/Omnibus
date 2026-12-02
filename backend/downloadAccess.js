'use strict';
// ─── Who may download (2026-12-02) ─────────────────────────────────────────────
// User: a kind of user short of an admin who may download, set person by person, shared by Comics and Books.
// Built as a permission on the user, not a third role: the sign-in check and every role comparison keep their two
// roles (admin, user), so nothing on the Comics side changes.
//   An admin always may.
//   While "Limit downloads" (the setting download_manager_admin_only) is off, every user may, as before.
//   While it is on: admins, and the users marked "May download" in Settings › People (users.can_download).
// A Downloader may do what any user could when downloads were open to all (search, get, follow, see the queue).
// Approving requests, the download clients and indexers, and library care stay the admin's.
// Every download check on the server comes here: auth.js requireDownloadAccess (the download routes of both sides),
// downloadRequests.js (get it or request it) and books/routes.js. The pages read their answer from GET /api/settings,
// which gives a user their own answer under the setting's name (server.js).
module.exports.createDownloadAccess = function createDownloadAccess({ db, getSetting }) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'can_download')) {
    db.exec('ALTER TABLE users ADD COLUMN can_download INTEGER NOT NULL DEFAULT 0');
  }
  const marked = db.prepare('SELECT can_download FROM users WHERE id = ?');
  // user: the signed-in user as the routes have it (req.user: { sub, role }).
  function mayDownload(user) {
    if (user?.role === 'admin') return true;
    if (getSetting('download_manager_admin_only') !== 'true') return true;
    const id = user?.sub ?? user?.id;
    return !!(id && marked.get(id)?.can_download);
  }
  return { mayDownload };
};
