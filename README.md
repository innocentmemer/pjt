# Stremio Multi-Source Add-on (v2)

This project replaces the earlier manifest-only hosting test with a Stremio add-on framework for three provider catalogs: XNXX, XVideos, and xHamster.

## What this version does

- Serves a Stremio manifest with `catalog`, `meta`, and `stream` resources.
- Creates three separate catalogs, one per configured source.
- Supports Stremio catalog search (`search` extra).
- Reads provider items from authorized HTTPS JSON feed endpoints configured through environment variables.
- Returns direct HTTPS media URLs to Stremio when an authorized feed supplies `videoUrl`.
- Returns `externalUrl` for a provider page when only `pageUrl` is supplied. This opens the website in an external browser; it is not native in-player playback.
- Supports a Base64url configuration path containing `{ "sources": ["xnxx", "xvideos", "xhamster"], "group": 1, "groupTotal": 1 }`.

## Important limitation

The project does **not** scrape these websites, extract hidden media URLs, defeat DRM, bypass access restrictions, or manufacture video links. The source names alone are not feed endpoints. The three catalogs will initially show a provider-launcher card until you configure a compatible JSON feed endpoint for that source. To play inside Stremio, each feed item must include a direct HTTPS media URL (`videoUrl`) that you are authorized to distribute and that the Stremio client can play. A page URL (`pageUrl`) only opens the original site in a browser.

## Feed format

Each configured feed endpoint must return JSON in either of these forms:

```json
{
  "items": [
    {
      "id": "unique-provider-item-id",
      "title": "Video title",
      "description": "Optional description",
      "poster": "https://cdn.example.org/poster.jpg",
      "pageUrl": "https://www.xnxx.com/video/example",
      "videoUrl": "https://cdn.example.org/video.mp4",
      "genres": ["Example"],
      "releaseInfo": "2026"
    }
  ]
}
```

Or a top-level JSON array of those items. `id` and `title` are required. Each item must include at least one of `pageUrl` or `videoUrl`. `pageUrl` must use the corresponding provider domain (or a subdomain). `videoUrl` must be HTTPS. `poster` and `background`, when supplied, must also be HTTPS.

- `pageUrl`: official provider page; returned as `externalUrl` if there is no direct video URL.
- `videoUrl`: direct HTTPS media URL; returned as Stremio's `url` stream field for in-player playback.

The feed endpoint itself must be an HTTPS URL returning JSON. If your private development feed uses a different schema, add a small normalizer in `normalizeFeedItem()` in `server.js` to map its fields to this format. Do not commit confidential endpoint URLs, API keys, or credentials to GitHub.

## Deploy on Render

1. Replace the old starter repository files with the files in this project: `package.json`, `server.js`, and `README.md`. Also upload `make-config.js`, `.env.example`, and `feed-example.json`.
2. In Render, open the existing Web Service. It should deploy automatically after the GitHub commit. If auto-deploy is disabled, use **Manual Deploy** -> **Deploy latest commit**.
3. Keep these settings:
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
   - Root directory: blank if files are in the repository root
4. Add the feed endpoint values in Render -> your service -> Environment -> Add Environment Variable:
   - `XNXX_FEED_URL`
   - `XVIDEOS_FEED_URL`
   - `XHAMSTER_FEED_URL`
   Add only the endpoints you are authorized to use. Keep secrets out of GitHub.
5. Save changes and redeploy.

## Test endpoints

- `https://YOUR-SERVICE.onrender.com/health` - service and feed configuration status.
- `https://YOUR-SERVICE.onrender.com/manifest.json` - default manifest.
- `https://YOUR-SERVICE.onrender.com/catalog/movie/xnxx.json` - XNXX catalog.
- `https://YOUR-SERVICE.onrender.com/catalog/movie/xvideos.json` - XVideos catalog.
- `https://YOUR-SERVICE.onrender.com/catalog/movie/xhamster.json` - xHamster catalog.

## Configuration URL

Run locally:

```bash
npm run make-config
```

Copy the printed Base64url path segment and construct:

```text
https://YOUR-SERVICE.onrender.com/BASE64URL_SEGMENT/manifest.json
```

This produces a manifest scoped to the three source identifiers and group 1 of 1. The same prefix is used automatically for catalog, metadata, and stream requests from Stremio.

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:10000/manifest.json`.

## Playback note

Stremio's direct `url` stream field is intended for a media URL the client can play. `externalUrl` opens a web page in an external browser. Supplying the homepage of a website as a stream does not turn that page into an in-player video stream.
