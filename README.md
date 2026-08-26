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
  real thumbnails and in-browser playback, both proxied through the
  backend (see "How thumbnails and playback actually work" below).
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
   |  GET ?action=adminVideo     -> one video's full bytes, as base64 JSON
   v
Google Apps Script Web App (Code.gs routes by ?action=, Admin.gs handles the admin* ones)
   |
   +-- Google Sheets  (Upload Log, Event Log, AEO Credentials)
   +-- Google Drive   (Private School Videos / PSRP root folders -> Markaz folders -> video files)
```

The dashboard loads `adminSummary` and `adminAllVideos` once on page load
(in parallel) and does everything else -- the folder grid, the video grid,
both search bars, every table -- from that data already in memory. Only
thumbnails and playback go back to the network, one request per video,
and only when you actually look at or click one.

## How thumbnails and playback actually work

Apps Script's `ContentService` can only serve *text* content -- there's no
way for a `doGet` to hand back raw image/video bytes with an `image/*` or
`video/*` content type. So `adminThumb` and `adminVideo` both return JSON
-- `{contentType, dataBase64}` -- and this dashboard decodes that into a
`data:` URI client-side (`fetchThumbDataUri` / `fetchVideoDataUri` /
`hydrateThumbs` in the inline script). This is the same encoding technique
the Android app already uses for uploads (base64 JSON POST), just read
back in the other direction -- proven, not experimental.

The tradeoff: there's no media streaming. A video's full bytes are decoded
into browser memory before playback starts, and scrubbing ahead can't seek
within a buffer the way a real media URL would. Fine for reviewing one
~20MB school video at a time (the compression pipeline's target); would
need a real streaming layer if usage ever grows well past that.

**Download progress.** While a video is being fetched, the player shows a
live progress bar driven by the bytes the browser has *actually received*
off the network — the same figure you'd see in the DevTools Network tab.
Apps Script can't hand us a download percentage, so the bar compares those
received bytes against `Content-Length` when the backend exposes it, and
otherwise against the recorded Drive file size as a best-effort target. The
byte count (e.g. `12.4 MB of ~18.0 MB transfer received`) is always real;
only the percentage target is approximate.

## Access

This dashboard is intentionally public -- no admin key, no login. It's
gated only by the obscurity of the Apps Script `/exec` URL in
`config.js`. That's not access control: the videos are of children in
schools, and anyone with that URL can browse and play all of them, across
every Markaz. Every `admin*` handler in `Admin.gs` already takes the
request object, so a shared-secret check is a small, contained change if
that tradeoff ever needs to be revisited -- it just isn't one today.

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
