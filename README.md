# Bhaavamritdhaara — Purushottam Bhaiya Dwara

Sacred devotional music — Anand Pranami bhajan playlist collection.

## Development

```bash
npm install
npm run dev
```

Open http://localhost:5173 in your browser.

## Adding playlists

Edit `src/data/playlists.json` and add a new entry:

```json
{
  "id": 5,
  "title": "Anand Pranami 9",
  "num": "IX",
  "url": "https://www.youtube.com/watch?v=...",
  "colors": ["#2D5A27", "#4A7A3E", "#1A3A14"]
}
```

No code changes needed — the grid renders from this file.

## Adding published books

Put the PDF and cover image in `public/`, then add the book's title, page
count, and asset paths to `src/data/books.json`. Run `npm run catalog:generate`
and `npm run catalog:validate`, and include both generated catalog files with
the book assets.

The Android app reads the deployed website, so new books appear after the web
deploy. For iOS, run `npm run capacitor:sync` to bundle the updated catalog
and PDFs before building the app.

## Deployment

Deployed via Netlify. Push to `main` to trigger a deploy.

Build command: `npm run build`
Publish directory: `dist/`
