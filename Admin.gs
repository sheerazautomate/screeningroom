/**
 * Admin.gs — read-only endpoints for the admin dashboard, routed from
 * doGet in Code.gs via ?action=admin*.
 *
 * No admin auth here by design: the dashboard is meant to be public, gated
 * only by the obscurity of the deployment URL — same low-stakes-internal-
 * tool posture as the rest of this backend (see validateNewPin_'s comment
 * in Code.gs). If that ever needs to change, every handler below takes `e`
 * already, so a shared token check would be a one-line addition per
 * handler, not a redesign.
 *
 * "Category" = which Drive root a video lives under. It's the only
 * classification that already exists in the data (the `folder` param on
 * upload/uploadChunk — see handleUpload_/handleUploadChunk_ in Code.gs):
 *   - "Private" → ROOT_FOLDER_ID ("Private School Videos")
 *   - "PSRP"    → PSRP_FOLDER_ID
 * A single Markaz can have folders under BOTH roots (an AEO can upload to
 * either category), so every listing below keys by (category, markaz),
 * never markaz alone.
 *
 * adminThumb and adminVideo return base64-encoded data inside JSON, not
 * raw image/video bytes — ContentService can only serve text content, so
 * a Blob return from doGet never actually reaches the browser as
 * something it can decode as media. See handleAdminThumb_'s comment.
 *
 * ADMIN_VIDEO_URL is the primary playback path: it makes the file
 * link-readable (Anyone with the link, Viewer) and hands the dashboard
 * Google Drive's own /preview URL, which the dashboard embeds in an
 * iframe (Drive's player). Direct uc?export=download links are avoided
 * because they 403 when used as a cross-origin <video src. adminVideoProxy_
 * is retained as the fallback for files that can't be played this way
 * (backend not redeployed, un-shareable file, etc.).
 *
 * NOTE the privacy posture change: switching playback to link-readable
 * files makes each video world-readable by link. That is deliberate and is
 * documented in the README — thumbnails stay on the base64 proxy.
 */

var CATEGORY_ROOTS_ = {
  Private: getRootFolderId_,
  PSRP: getPsrpRootFolderId_
};

var ADMIN_SUMMARY_CACHE_KEY_ = 'admin_summary_v1';
var ADMIN_SUMMARY_CACHE_SECONDS_ = 300; // 5 min — keeps the full Drive walk
                                          // off the hot path; ?nocache=1 skips it

/**
 * Walks every Markaz folder under both category roots. This is the one
 * place that touches Drive for listings — adminSummary and adminSearch
 * both build on it, so a slow Drive.list only happens once per call, not
 * once per Markaz.
 */
function scanAllVideos_() {
  var results = [];
  Object.keys(CATEGORY_ROOTS_).forEach(function (category) {
    var root = DriveApp.getFolderById(CATEGORY_ROOTS_[category]());
    var markazFolders = root.getFolders();
    while (markazFolders.hasNext()) {
      var mf = markazFolders.next();
      var markazName = mf.getName();
      if (markazName === 'UploadTemp') continue; // chunk staging area, not a Markaz
      var files = mf.getFiles();
      while (files.hasNext()) {
        var f = files.next();
        results.push({
          category: category,
          markaz: markazName,
          fileId: f.getId(),
          name: f.getName(),
          size: f.getSize(),
          modified: f.getLastUpdated().toISOString(),
          mimeType: f.getMimeType()
        });
      }
    }
  });
  return results;
}

/** Lists videos in a single (category, markaz) folder. Empty array if the folder doesn't exist yet (no uploads for that category there). */
function listMarkazVideos_(category, markazName) {
  var root = DriveApp.getFolderById(CATEGORY_ROOTS_[category]());
  var folders = root.getFoldersByName(markazName);
  if (!folders.hasNext()) return [];
  var folder = folders.next();
  var files = folder.getFiles();
  var out = [];
  while (files.hasNext()) {
    var f = files.next();
    out.push({
      fileId: f.getId(),
      name: f.getName(),
      size: f.getSize(),
      modified: f.getLastUpdated().toISOString(),
      mimeType: f.getMimeType()
    });
  }
  out.sort(function (a, b) { return a.name.localeCompare(b.name); });
  return out;
}

/**
 * Summary: totals, category split, per-Markaz breakdown (including Markaz
 * with zero uploads so far, sourced from the credentials roster rather
 * than Drive), storage vs. the 15GB free-tier budget the compression
 * targets are tuned around (see README.md Section 2), and a failed-upload
 * count. Cached for ADMIN_SUMMARY_CACHE_SECONDS_ since this walks all
 * Markaz folders in both roots; pass ?nocache=1 right after a batch of
 * uploads to force a fresh read.
 */
function handleAdminSummary_(e) {
  var cache = CacheService.getScriptCache();
  var skipCache = e && e.parameter && e.parameter.nocache;
  if (!skipCache) {
    var cached = cache.get(ADMIN_SUMMARY_CACHE_KEY_);
    if (cached) return jsonOutput_(JSON.parse(cached));
  }

  var videos = scanAllVideos_();
  var byCategory = { Private: { count: 0, bytes: 0 }, PSRP: { count: 0, bytes: 0 } };
  var byMarkaz = {};
  var totalBytes = 0;

  function ensureMarkaz(name) {
    if (!byMarkaz[name]) {
      byMarkaz[name] = {
        Private: { count: 0, bytes: 0 },
        PSRP: { count: 0, bytes: 0 },
        lastUpload: null
      };
    }
    return byMarkaz[name];
  }

  videos.forEach(function (v) {
    totalBytes += v.size;
    byCategory[v.category].count++;
    byCategory[v.category].bytes += v.size;

    var m = ensureMarkaz(v.markaz);
    m[v.category].count++;
    m[v.category].bytes += v.size;
    if (!m.lastUpload || v.modified > m.lastUpload) {
      m.lastUpload = v.modified;
    }
  });

  var aeoByMarkaz = {};
  getAllAeoRows_().forEach(function (row) {
    ensureMarkaz(row.markaz);
    aeoByMarkaz[row.markaz] = row.aeoName;
  });

  var result = {
    totalVideos: videos.length,
    totalBytes: totalBytes,
    storageBudgetBytes: 15 * 1024 * 1024 * 1024, // 15GB free Drive tier, see README.md Section 2
    driveQuota: getDriveQuota_(), // live numbers from Drive itself; null if About.get fails for any reason
    byCategory: byCategory,
    byMarkaz: byMarkaz,
    aeoByMarkaz: aeoByMarkaz,
    failedUploadCount: getFailedUploadRows_().length,
    generatedAt: new Date().toISOString()
  };

  cache.put(ADMIN_SUMMARY_CACHE_KEY_, JSON.stringify(result), ADMIN_SUMMARY_CACHE_SECONDS_);
  return jsonOutput_(result);
}

/**
 * Real Drive storage numbers (as opposed to storageBudgetBytes above, which
 * is just the known free-tier constant this project's compression targets
 * are tuned around). Returns null instead of throwing if About.get ever
 * fails or a workspace account reports no fixed limit — callers should
 * treat that as "unavailable", not as zero usage.
 */
function getDriveQuota_() {
  try {
    var about = Drive.About.get({ fields: 'storageQuota' });
    var q = about.storageQuota || {};
    if (q.limit == null || q.usage == null) return null; // unlimited-storage accounts omit `limit`
    var limitBytes = Number(q.limit);
    var usageBytes = Number(q.usage);
    return {
      usageBytes: usageBytes,
      limitBytes: limitBytes,
      freeBytes: Math.max(0, limitBytes - usageBytes),
      usedPercent: Math.round((usageBytes / limitBytes) * 1000) / 10
    };
  } catch (err) {
    return null;
  }
}

/**
 * Videos for one Markaz + category, cross-referenced against the Upload
 * Log for uploader attribution (Drive's own metadata only has "last
 * modified", not who did it — the log has the AEO name per filename).
 */
function handleAdminMarkazVideos_(e) {
  var markaz = e.parameter.markaz;
  var category = e.parameter.category;
  if (!markaz || !CATEGORY_ROOTS_[category]) {
    return errorOutput_('markaz and a valid category (Private or PSRP) are required.');
  }

  var videos = listMarkazVideos_(category, markaz);

  var logBySchool = {};
  getLogRowsForMarkaz_(markaz).forEach(function (row) {
    var prior = logBySchool[row.schoolName];
    if (!prior || new Date(row.timestamp) > new Date(prior.timestamp)) {
      logBySchool[row.schoolName] = row;
    }
  });

  videos.forEach(function (v) {
    var log = logBySchool[v.name];
    v.uploadedBy = log ? log.aeoName : null;
    v.uploadedAt = log ? log.timestamp : v.modified;
  });

  return jsonOutput_({ markaz: markaz, category: category, videos: videos });
}

/**
 * School-name search across every Markaz/category (or narrowed to one of
 * either via optional params) — used both for the global search bar and,
 * with markaz+category set, as a server-side option for the in-folder
 * filter (the dashboard actually filters in-folder client-side instead,
 * since that list is already loaded, but the option exists here too).
 * Live scan, not cached — search is on-demand, not on every page load.
 */
function handleAdminSearch_(e) {
  var q = String(e.parameter.q || '').trim().toLowerCase();
  if (!q) return jsonOutput_({ query: '', results: [] });

  var markazFilter = e.parameter.markaz || null;
  var categoryFilter = e.parameter.category || null;

  var results = scanAllVideos_().filter(function (v) {
    if (markazFilter && v.markaz !== markazFilter) return false;
    if (categoryFilter && v.category !== categoryFilter) return false;
    return v.name.toLowerCase().indexOf(q) !== -1;
  });

  return jsonOutput_({ query: q, results: results });
}

/**
 * Proxies a Drive-generated video thumbnail through the script's own
 * OAuth identity, so the dashboard never needs any file made public.
 *
 * IMPORTANT: this returns JSON with base64 data, not a raw image. Apps
 * Script's ContentService can only serve text-based content (JSON, XML,
 * CSV, etc.) — there's no way for doGet to hand back raw binary with an
 * image/video content type, so a Blob return here never actually reaches
 * the browser as a usable image (this was the cause of "no preview" /
 * "No video with supported format" in the dashboard). Base64-in-JSON,
 * decoded client-side into a data: URI, is the correct approach — it's
 * the same technique the Android app already uses for uploads, just in
 * the other direction (see README.md's "base64 JSON POST").
 */
function handleAdminThumb_(e) {
  var fileId = e.parameter.fileId;
  if (!fileId) return errorOutput_('fileId required.');

  var meta;
  try {
    meta = Drive.Files.get(fileId, { fields: 'thumbnailLink' });
  } catch (err) {
    return errorOutput_('Could not read file metadata: ' + (err.message || String(err)));
  }
  if (!meta.thumbnailLink) {
    return errorOutput_('No thumbnail available for this file.');
  }

  // Drive's default thumbnail is small (~s220); ask for a larger render for
  // a sharper gallery grid. Falls back to the original link if the size
  // pattern isn't present.
  var url = meta.thumbnailLink.replace(/=s\d+$/, '=s400');

  var resp = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) {
    return errorOutput_('Thumbnail fetch failed (' + resp.getResponseCode() + ').');
  }
  var blob = resp.getBlob();
  return jsonOutput_({
    contentType: blob.getContentType() || 'image/jpeg',
    dataBase64: Utilities.base64Encode(blob.getBytes())
  });
}

/**
 * Primary playback path: ensures a video file is link-readable (Anyone
 * with the link, Viewer) and returns Google Drive's own preview URL, which
 * the dashboard embeds in an iframe.
 *
 * Why embed rather than point a <video> at a direct link: Drive's
 * uc?export=download endpoint is a *download* URL — it needs a cookie
 * handshake and 403s when requested cross-origin as a <video src>, so the
 * browser would show the file as a download, never as a player. The
 * /preview URL is Drive's player, which is the one reliable way to play a
 * public Drive video on another site (no CORS rejection, no per-file size
 * cap). The tradeoff is that it's Google's player, not the dashboard's own
 * themed controls.
 *
 * The sharing is set here (rather than once at upload time) so it stays
 * self-healing: the first time a video is opened it becomes link-shareable,
 * videos nobody has opened stay private, and if one is ever un-shared it's
 * re-shared on the next open. This does one Drive ACL write per open — fine
 * for a low-volume admin dashboard.
 *
 * NOTE: this makes the file world-readable by link (the deliberate trade-off
 * in the README). Anyone with the file ID can read the video directly from
 * Drive. Thumbnails are unaffected — they still go through adminThumb_.
 *
 * Returns {success, fileId, size, mimeType, embedUrl}. Returns an error
 * output on any failure so the dashboard falls back to handleAdminVideoProxy_.
 */
function handleAdminVideoUrl_(e) {
  var fileId = e.parameter.fileId;
  if (!fileId) return errorOutput_('fileId required.');
  try {
    var file = DriveApp.getFileById(fileId);
    // Make it link-readable so Drive's preview player will serve it.
    // Idempotent — safe to call on an already-shared file.
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return jsonOutput_({
      success: true,
      fileId: fileId,
      size: file.getSize(),
      mimeType: file.getMimeType(),
      // Drive's own embeddable player. Also served without Google login.
      embedUrl: 'https://drive.google.com/file/d/' + encodeURIComponent(fileId) + '/preview'
    });
  } catch (err) {
    return errorOutput_('Could not play file directly: ' + (err.message || String(err)));
  }
}

/**
 * Fallback playback: proxies the full video through the script's own Drive
 * access, so the gallery works with no Google login and no public sharing
 * on the files. Same base64-in-JSON shape as handleAdminThumb_, for the
 * same reason (see that function's comment) — the dashboard fetches this,
 * then sets the <video> element's src to a data: URI built from it.
 *
 * Known limitations:
 * - No streaming. This isn't just "no Range support" — the whole file is
 *   base64-encoded into one JSON response and decoded into memory in the
 *   browser before playback can start, and scrubbing ahead can't seek
 *   within a buffer the way a real video URL would. Fine for reviewing a
 *   single ~20MB school video at a time (the compression pipeline's
 *   target — see main README.md); would need a real streaming layer
 *   (e.g. a small relay service, or making files viewable via Drive's
 *   own player) if usage grows well past that.
 * - Every request re-fetches and re-encodes the file — there's no
 *   caching here, since CacheService's ~100KB-per-key limit is far too
 *   small for video.
 */
function handleAdminVideoProxy_(e) {
  var fileId = e.parameter.fileId;
  if (!fileId) return errorOutput_('fileId required.');
  try {
    var blob = DriveApp.getFileById(fileId).getBlob();
    return jsonOutput_({
      contentType: blob.getContentType() || 'video/mp4',
      dataBase64: Utilities.base64Encode(blob.getBytes()),
      size: blob.getBytes().length
    });
  } catch (err) {
    return errorOutput_('Video not found or inaccessible: ' + (err.message || String(err)));
  }
}

/**
 * Flat list of every video across every Markaz and category, cross-
 * referenced against the Upload Log for uploader/timestamp attribution
 * (same idea as handleAdminMarkazVideos_, just for everything at once).
 *
 * Deliberately its own endpoint rather than a field on adminSummary: at
 * ~500 videos this list runs well past CacheService's ~100KB-per-key
 * limit, so it can't ride along in that cached payload. This one is
 * always a live scan — fine, since it's meant to be fetched once when a
 * dashboard loads, not polled.
 */
function handleAdminAllVideos_(e) {
  var videos = scanAllVideos_();
  var logIndex = getUploadLogIndex_();
  var aeoByMarkaz = {};
  getAllAeoRows_().forEach(function (row) { aeoByMarkaz[row.markaz] = row.aeoName; });

  var out = videos.map(function (v) {
    var logEntry = logIndex[v.markaz] && logIndex[v.markaz][v.name];
    return {
      fileId: v.fileId,
      schoolName: v.name.replace(/\.[^.]+$/, ''),
      markaz: v.markaz,
      category: v.category,
      sizeBytes: v.size,
      timestamp: (logEntry && logEntry.timestamp) || v.modified,
      aeoName: (logEntry && logEntry.aeoName) || aeoByMarkaz[v.markaz] || null
    };
  });

  return jsonOutput_({ videos: out });
}

/**
 * Upload Log, read once and indexed as { markaz: { schoolFileName: {aeoName, timestamp} } }
 * (most recent attempt per school kept). A single full-sheet read shared
 * across every Markaz, instead of getLogRowsForMarkaz_ called once per
 * Markaz (which would re-read/re-filter the whole sheet 23 times).
 */
function getUploadLogIndex_() {
  var sheet = getLogSheet_();
  var lastRow = sheet.getLastRow();
  var index = {};
  if (lastRow < 2) return index;

  var values = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
  values.forEach(function (row) {
    var markaz = row[LOG_COL_MARKAZ - 1];
    var school = row[LOG_COL_SCHOOL - 1];
    var ts = row[LOG_COL_TIMESTAMP - 1] instanceof Date
      ? row[LOG_COL_TIMESTAMP - 1].toISOString()
      : String(row[LOG_COL_TIMESTAMP - 1]);

    if (!index[markaz]) index[markaz] = {};
    var prior = index[markaz][school];
    if (!prior || new Date(ts) > new Date(prior.timestamp)) {
      index[markaz][school] = { aeoName: row[LOG_COL_AEO_NAME - 1], timestamp: ts };
    }
  });
  return index;
}

/** Every non-success row from the Upload Log, most recent first. */
function getFailedUploadRows_() {
  var sheet = getLogSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var status = String(row[LOG_COL_STATUS - 1]);
    if (status !== 'success') {
      out.push({
        timestamp: row[LOG_COL_TIMESTAMP - 1] instanceof Date
          ? row[LOG_COL_TIMESTAMP - 1].toISOString()
          : String(row[LOG_COL_TIMESTAMP - 1]),
        aeoName: row[LOG_COL_AEO_NAME - 1],
        markaz: row[LOG_COL_MARKAZ - 1],
        schoolName: row[LOG_COL_SCHOOL - 1],
        status: status
      });
    }
  }
  out.sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); });
  return out;
}

function handleAdminFailures_(e) {
  return jsonOutput_({ failures: getFailedUploadRows_() });
}

/**
 * Event Log rows (login/compress/upload lifecycle events — see
 * handleLogEvent_ in Code.gs), most recent first. ?status=failure narrows
 * to failures only (the dashboard's default view); ?limit=N caps the count
 * (default 200).
 */
function handleAdminEvents_(e) {
  var sheet = getEventLogSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return jsonOutput_({ events: [] });

  var statusFilter = e.parameter.status || null;
  var limit = Number(e.parameter.limit) || 200;

  var values = sheet.getRange(2, 1, lastRow - 1, 8).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var status = String(row[EVT_COL_STATUS - 1]);
    if (statusFilter && status !== statusFilter) continue;
    out.push({
      timestamp: row[EVT_COL_TIMESTAMP - 1] instanceof Date
        ? row[EVT_COL_TIMESTAMP - 1].toISOString()
        : String(row[EVT_COL_TIMESTAMP - 1]),
      aeoName: row[EVT_COL_AEO_NAME - 1],
      markaz: row[EVT_COL_MARKAZ - 1],
      stage: row[EVT_COL_STAGE - 1],
      status: status,
      message: row[EVT_COL_MESSAGE - 1],
      device: row[EVT_COL_DEVICE - 1],
      appVersion: row[EVT_COL_APP_VERSION - 1]
    });
  }
  out.sort(function (a, b) { return new Date(b.timestamp) - new Date(a.timestamp); });
  if (out.length > limit) out = out.slice(0, limit);
  return jsonOutput_({ events: out });
}
