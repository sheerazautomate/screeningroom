/**
 * Code.gs — Web App entry points.
 *
 * doPost actions: login, changePassword, upload, uploadChunk
 * doGet: upload history for the calling AEO's Markaz (?token=...)
 *
 * Every handler is wrapped so the endpoint always returns clean JSON, even
 * on unexpected errors — this matters both for the app (which must be able
 * to parse every response) and for the Step 0 reliability test, where a
 * bare stack-trace HTML page would be indistinguishable from the documented
 * intermittent-500 failure mode.
 */

var MIME_BY_EXTENSION_ = {
  mp4: 'video/mp4',
  '3gp': 'video/3gpp',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm'
};

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function errorOutput_(message) {
  return jsonOutput_({ success: false, error: message });
}

function doPost(e) {
  var data;
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return errorOutput_('Malformed request body.');
  }

  try {
    switch (data.action) {
      case 'login':
        return handleLogin_(data);
      case 'changePassword':
        return handleChangePassword_(data);
      case 'upload':
        return handleUpload_(data);
      case 'uploadChunk':
        return handleUploadChunk_(data);
      case 'logEvent':
        return handleLogEvent_(data);
      default:
        return errorOutput_('Unknown action: ' + data.action);
    }
  } catch (err) {
    return errorOutput_(err.message || String(err));
  }
}

/**
 * Routed by ?action=. No action (or an action doGet doesn't recognize)
 * falls through to the original behavior: AEO upload history for the
 * Markaz in the caller's token. This keeps the Android app's existing
 * `doGet?token=...` call working unchanged.
 *
 * The admin* actions (see Admin.gs) are read-only dashboard endpoints with
 * no auth of their own — deliberate, per the dashboard's public/no-login
 * design. All of them, including adminThumb/adminVideo, return JSON —
 * ContentService can't serve raw binary, so the media endpoints return
 * base64 data for the dashboard to decode into a data: URI client-side.
 */
function doGet(e) {
  try {
    switch (e.parameter.action) {
      case 'adminSummary':
        return handleAdminSummary_(e);
      case 'adminMarkazVideos':
        return handleAdminMarkazVideos_(e);
      case 'adminAllVideos':
        return handleAdminAllVideos_(e);
      case 'adminSearch':
        return handleAdminSearch_(e);
      case 'adminThumb':
        return handleAdminThumb_(e);
      case 'adminVideoUrl':
        return handleAdminVideoUrl_(e);
      case 'adminVideo':
        return handleAdminVideoProxy_(e);
      case 'adminFailures':
        return handleAdminFailures_(e);
      case 'adminEvents':
        return handleAdminEvents_(e);
      default:
        var token = e.parameter.token;
        var payload = verifySessionToken_(token);
        var rows = getLogRowsForMarkaz_(payload.markaz);
        return jsonOutput_(rows);
    }
  } catch (err) {
    return errorOutput_(err.message || String(err));
  }
}

function handleLogin_(data) {
  var username = data.username;
  var pin = data.pin;
  if (!username || !pin) {
    return errorOutput_('Invalid username or PIN.');
  }

  var row = findAeoRow_(username);
  if (!row) {
    return errorOutput_('Invalid username or PIN.');
  }

  var computedHash = hashPin_(pin, row.salt);
  if (computedHash !== row.pinHash) {
    return errorOutput_('Invalid username or PIN.');
  }

  var token = createSessionToken_(row.aeoName, row.markaz, row.mustChangePassword);
  return jsonOutput_({
    success: true,
    token: token,
    markaz: row.markaz,
    mustChangePassword: row.mustChangePassword
  });
}

function handleChangePassword_(data) {
  var payload = verifySessionToken_(data.token);
  var newPin = data.newPin;

  var pinError = validateNewPin_(newPin);
  if (pinError) {
    return errorOutput_(pinError);
  }

  var row = findAeoRow_(payload.aeoName);
  if (!row) {
    return errorOutput_('Account not found.');
  }

  var newSalt = generateSalt_();
  var newHash = hashPin_(newPin, newSalt);
  updateAeoPin_(row.rowIndex, newHash, newSalt, false);

  var freshToken = createSessionToken_(payload.aeoName, payload.markaz, false);
  return jsonOutput_({ success: true, token: freshToken });
}

/**
 * Light-touch validation — this is a low-stakes internal tool, so the bar
 * is "not the literal default" and "not trivially guessable", not a full
 * password policy.
 */
function validateNewPin_(pin) {
  if (!pin || !/^\d{4,6}$/.test(String(pin))) {
    return 'PIN must be 4 to 6 digits.';
  }
  var s = String(pin);
  if (s === getDefaultPin_()) {
    return 'Choose a PIN different from the default.';
  }
  if (/^(\d)\1+$/.test(s)) {
    return 'PIN cannot be all the same digit.';
  }
  var ascending = '0123456789';
  var descending = '9876543210';
  if (ascending.indexOf(s) !== -1 || descending.indexOf(s) !== -1) {
    return 'PIN cannot be a simple sequence.';
  }
  return null;
}

function handleUpload_(data) {
  var payload = verifySessionToken_(data.token);

  if (payload.mustChangePassword) {
    return errorOutput_('You must set a new PIN before uploading.');
  }

  if (!data.filename || !data.videoBase64) {
    return errorOutput_('Missing filename or video data.');
  }

  var bytes;
  try {
    bytes = Utilities.base64Decode(data.videoBase64);
  } catch (err) {
    return errorOutput_('Invalid video data encoding.');
  }

  return finalizeUpload_(payload, data.filename, bytes, data.folder);
}

/**
 * Chunked counterpart to handleUpload_ — the app reads the compressed file
 * off disk and POSTs it in fixed-size pieces (see android-app/www/js/app.js
 * runUploadOnly) instead of loading the whole file into memory at once,
 * which OOMs on-device for the larger outputs long source videos produce.
 * Each chunk is staged as its own temp Drive file (saveUploadChunk_); the
 * final chunk triggers assembly (assembleUploadChunks_) and reuses the same
 * save/log path as the single-shot upload.
 */
function handleUploadChunk_(data) {
  var payload = verifySessionToken_(data.token);

  if (payload.mustChangePassword) {
    return errorOutput_('You must set a new PIN before uploading.');
  }

  if (!data.uploadId || !data.filename || data.chunkIndex == null || !data.totalChunks || !data.chunkBase64) {
    return errorOutput_('Missing chunk metadata.');
  }

  var chunkIndex = Number(data.chunkIndex);
  var totalChunks = Number(data.totalChunks);
  if (isNaN(chunkIndex) || isNaN(totalChunks) || chunkIndex < 0 || chunkIndex >= totalChunks) {
    return errorOutput_('Invalid chunk index.');
  }

  var chunkBytes;
  try {
    chunkBytes = Utilities.base64Decode(data.chunkBase64);
  } catch (err) {
    return errorOutput_('Invalid chunk data encoding.');
  }

  try {
    saveUploadChunk_(data.uploadId, chunkIndex, chunkBytes);
  } catch (err) {
    return errorOutput_('Could not store chunk: ' + (err.message || String(err)));
  }

  if (chunkIndex < totalChunks - 1) {
    return jsonOutput_({ success: true, chunkIndex: chunkIndex });
  }

  var bytes;
  try {
    bytes = assembleUploadChunks_(data.uploadId, totalChunks);
  } catch (err) {
    return errorOutput_('Upload failed: ' + (err.message || String(err)));
  }

  return finalizeUpload_(payload, data.filename, bytes, data.folder);
}

/**
 * Client-side telemetry sink (app.js / telemetry.js): records one lifecycle
 * event (login, video pick, compression, an upload chunk, ...) so failures
 * can be traced by stage and device instead of only knowing whether a
 * finished upload attempt succeeded or not. Deliberately tolerant — a
 * missing/expired token still gets logged (as best-effort "anonymous" or
 * whatever username the client attempted), since login failures and
 * pre-auth crashes are exactly the events this exists to catch. Never lets
 * a telemetry call fail loudly: the client fires these without waiting on
 * or surfacing the result.
 */
function handleLogEvent_(data) {
  var aeoName = 'anonymous';
  var markaz = '';

  if (data.token) {
    try {
      var payload = verifySessionToken_(data.token);
      aeoName = payload.aeoName;
      markaz = payload.markaz;
    } catch (err) {
      // Token missing/expired/invalid — still log the event below, just
      // without identity from it.
    }
  }
  if (aeoName === 'anonymous' && data.username) {
    aeoName = String(data.username).slice(0, 100);
  }

  appendEventLogRow_({
    timestamp: new Date(),
    aeoName: aeoName,
    markaz: markaz,
    stage: String(data.stage || 'unknown').slice(0, 50),
    status: String(data.status || '').slice(0, 20),
    message: String(data.message || '').slice(0, 500),
    device: String(data.device || '').slice(0, 300),
    appVersion: String(data.appVersion || '').slice(0, 20)
  });

  return jsonOutput_({ success: true });
}

/**
 * Shared tail of both upload paths: sanitize/save to Drive, log the result
 * (success or failure), and shape the JSON response.
 */
function finalizeUpload_(payload, filename, bytes, folderType) {
  var safeName = sanitizeFilename_(filename);
  var ext = (safeName.split('.').pop() || '').toLowerCase();
  var mimeType = MIME_BY_EXTENSION_[ext] || 'video/mp4';
  var blob = Utilities.newBlob(bytes, mimeType, safeName);

  try {
    var result = saveVideoToDrive_(payload.markaz, safeName, blob, folderType);
    appendLogRow_({
      timestamp: new Date(),
      aeoName: payload.aeoName,
      markaz: payload.markaz,
      schoolName: safeName,
      status: 'success',
      fileSizeBytes: bytes.length,
      fileUrl: result.fileUrl
    });
    return jsonOutput_({ success: true, fileId: result.fileId, fileUrl: result.fileUrl });
  } catch (err) {
    appendLogRow_({
      timestamp: new Date(),
      aeoName: payload.aeoName,
      markaz: payload.markaz,
      schoolName: safeName,
      status: 'failed: ' + (err.message || String(err)),
      fileSizeBytes: bytes.length,
      fileUrl: ''
    });
    return errorOutput_('Upload failed: ' + (err.message || String(err)));
  }
}
