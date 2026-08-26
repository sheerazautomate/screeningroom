# ScreeningRoom

A dark, futuristic admin dashboard for the vCompress video pipeline: storage
usage vs. Drive's real quota, a Markaz-by-Markaz breakdown split by category,
and a "Screening Room" for browsing and playing back uploaded school videos.

This shares a backend with the vCompress dashboard (in the main vCompress
repo's `dashboard/` folder) -- same `Code.gs`/`Admin.gs`, two different
frontends. Use whichever theme fits the moment; both stay in sync
automatically since they read the same live data.

## Features

* **Futuristic UI**: dark theme, boot-up animation, light/dark toggle.
* **Storage vs. real Drive quota**: live numbers from Drive's own
  `About.get`, not just the known 15GB free-tier constant (shown as a
  fallback if the live lookup ever fails).
* **Category-aware**: the storage breakdown, the Markaz table, and
  Screening Room's browsing all split Private School Videos vs. PSRP,
  since a Markaz can have uploads under either.
* **Screening Room**: folder-grid -> video-grid browsing per Markaz, with
  real thumbnails (proxied) and streaming in-browser playback (served
  directly from Drive), see "How thumbnails and playback actually work"
  below.
* **Search**: by school, Markaz, or AEO name, globally or within an open
  Markaz.

## Tech Stack

* **Frontend**: a single self-contained `index.html` (vanilla HTML5, CSS,
  ES2017+ JS) plus `config.js` for the one setting it needs. No build step.
* **Backend**: Google Apps Script (`Code.gs`/`Admin.gs`), reading directly
  from Google Sheets (Upload Log / Event Log / AEO Credentials) and
  Google Drive (the actual video files). No database in between -- Drive
  and Sheets *are* the database.
* **Hosting**: any static host works (GitHub Pages, Vercel, etc.) -- it's
  just static files.

There is no Supabase anywhere in this pipeline, despite what an earlier
version of this README said. That diagram never matched what's actually
deployed.

## How it actually works

```
Browser (this dashboard)
   |
   |  GET ?action=adminSummary   -> totals, category split, per-Markaz breakdown, live Drive quota
   |  GET ?action=adminAllVideos -> flat list of every video, every Markaz/category
   |  GET ?action=adminThumb     -> one video's thumbnail, as base64 JSON
   |  GET ?action=adminVideoUrl  -> makes the file link-readable, returns direct Drive URL (playback streams it)
   |  GET ?action=adminVideo     -> fallback: one video's full bytes, as base64 JSON (proxy path)
   v
Google Apps Script Web App (Code.gs routes by ?action=, Admin.gs handles the admin* ones)
   |
   +-- Google Sheets  (Upload Log, Event Log, AEO Credentials)
   +-- Google Drive   (Private School Videos / PSRP root folders -> Markaz folders -> video files)
```

The dashboard loads `adminSummary` and `adminAllVideos` once on page load
(in parallel) and does everything else -- the folder grid, the video grid,
both search bars, every table -- from that data already in memory. Only
thumbnails and playback go back to the network (playback to Drive directly,
one request per video), and only when you actually look at or click one.

## How thumbnails and playback actually work

**Thumbnails** still go through the backend proxy. Apps Script's
`ContentService` can only serve *text* content, so `adminThumb` returns
`{contentType, dataBase64}` and the dashboard decodes it into a `data:`
URI client-side (`fetchThumbDataUri` / `hydrateThumbs`). Thumbnails are
small, so the base64 overhead is a non-issue and they stay private.

**Playback now streams directly from Drive.** `adminVideoUrl`
(`?action=adminVideoUrl&fileId=...`) makes the file link-readable (Anyone
with the link, Viewer) and returns a direct Drive download URL
(`https://drive.google.com/uc?export=download&id=...&confirm=t`). The
dashboard sets the `<video>` element's `src` to that URL, so the browser
streams the raw bytes with real Range/seek support -- no base64 inflation,
no whole-file decode into memory before playback starts, and scrubbing the
timeline seeks the network instead of sitting on a fully-buffered blob.
The `confirm=t` query passes Google's "can't scan this file for viruses"
interstitial for the 100MB+ uploads this dashboard tracks.

**Fallback.** If the file can't be streamed directly (un-shareable file,
Google returning HTML instead of media, a timeout), the dashboard
automatically falls back to the old `adminVideo` base64 proxy
(`fetchVideoDataUri`), which decodes the whole file into a `data:` URI.
That path kept the historically-important "no public sharing / no Google
sign-in" behavior; here it's a safety net, not the default.

**Download progress.** The byte-based progress bar appears only on the
proxy fallback path (where the browser receives the base64 JSON). On the
direct-stream path the browser does the streaming, so we show a brief
"Connecting…" state until `canplay`, then hand over to the native controls.

## Access

This dashboard is intentionally public -- no admin key, no login. It's
gated only by the obscurity of the Apps Script `/exec` URL in
`config.js`. That's not access control: the videos are of children in
schools, and anyone with that URL can browse and play all of them, across
every Markaz. Every `admin*` handler in `Admin.gs` already takes the
request object, so a shared-secret check is a small, contained change if
that tradeoff ever needs to be revisited -- it just isn't one today.

**Playback makes each video link-shared.** Because playback streams the
bytes directly from Drive rather than through the backend, every video the
dashboard plays is set to "Anyone with the link, Viewer" on first open
(see `handleAdminVideoUrl_`). That means anyone who obtains the file ID --
and file IDs are already visible to anyone with the dashboard URL -- can
read that video straight from Drive. Thumbnails and the fallback proxy
path remain private. If that exposure is ever unacceptable, either revert
to the proxy-only path or move hosting to a store/CDN with signed URLs;
there is no way to stream a private Google Drive file directly.

## Category

"Category" = which Drive root a video lives under -- Private School
Videos or PSRP. It's the only classification that exists in the data. A
single Markaz can have folders under both roots, so the folder-grid's
mini storage bar, the Markaz breakdown table, and Screening Room's
per-Markaz view (category tabs) all key by (category, Markaz), never
Markaz alone.

## Deploy

1. **Deploy the backend first**, if you haven't already -- `Admin.gs` +
   the routing in `Code.gs` need to be live (Apps Script editor -> Deploy
   -> Manage deployments -> new version).
2. **Paste that deployment's `/exec` URL** into `config.js`'s `API_URL`.
   Same URL as the vCompress dashboard uses.
3. **Host the three files** (`index.html`, `config.js`, `logo.png`) --
   GitHub Pages, Vercel, or anywhere else that serves static files as-is.
