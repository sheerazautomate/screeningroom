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
  real thumbnails (proxied) and in-browser playback via Google Drive's own
  player (embedded iframe), see "How thumbnails and playback actually work"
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
   |  GET ?action=adminVideoUrl  -> makes the file link-readable, returns Drive's /preview URL (embedded in an iframe)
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
thumbnails and playback go back to the network (playback via Drive's player,
one request per video), and only when you actually look at or click one.

## How thumbnails and playback actually work

**Thumbnails** still go through the backend proxy. Apps Script's
`ContentService` can only serve *text* content, so `adminThumb` returns
`{contentType, dataBase64}` and the dashboard decodes it into a `data:`
URI client-side (`fetchThumbDataUri` / `hydrateThumbs`). Thumbnails are
small, so the base64 overhead is a non-issue and they stay private.

**Playback uses Google Drive's own player.** `adminVideoUrl`
(`?action=adminVideoUrl&fileId=...`) makes the file link-readable (Anyone
with the link, Viewer) and returns Drive's preview URL
(`https://drive.google.com/file/d/<ID>/preview`). The dashboard embeds that
in an iframe inside the player box, so Drive's own player streams the video
-- no base64 inflation, no 50MB Apps Script response cap, and no CORS
rejection. This is the one reliable way to play a public Drive video on
another site and it works for any file size.

We deliberately do **not** point a `<video>` at Drive's
`uc?export=download` URL: that is a *download* endpoint requiring a cookie
handshake, and it 403s when requested cross-origin as a video source (the
browser would treat the file as a download, never a player). The tradeoff
of using `/preview` is that Google's player (native controls) is shown
rather than the dashboard's own themed controls.

**Fallback.** If the file can't be played this way (backend not redeployed,
file still un-shareable, a timeout), the dashboard automatically falls back
to the old `adminVideo` base64 proxy (`fetchVideoDataUri`), which decodes
the whole file into a `data:` URI. That path keeps the historically-
important "no public sharing / no Google sign-in" behavior; it's a safety
net, not the default, and it can only handle files up to roughly 25MB
(Apps Script's ContentService caps responses, so the largest videos here
must use the Drive player).

**Download button.** The player footer includes a "Download video" button
that opens Drive's export URL
(`https://drive.google.com/uc?export=download&id=<ID>&confirm=t`) in a new
tab. That endpoint works as a *download* (a fresh tab gets the cookie
handshake it needs) even though it can't be used as an in-page `<video>`
source — and the `confirm=t` parameter skips the virus-scan interstitial on
larger files.

**Download progress.** The byte-based progress bar appears only on the
proxy fallback path (where the browser receives the base64 JSON). On the
Drive-player path, Google's player handles playback and progress internally.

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
