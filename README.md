# Readlo

Readlo is a mobile-friendly PDF reader PWA focused on two reading pain points:

1. **Keep screen awake while reading** using the Screen Wake Lock API where supported.
2. **Resume exactly where you stopped** by saving the reader's last page and zoom locally.

## Features in this v0.1

- Import PDF books directly into the app.
- Store imported PDFs locally in **IndexedDB** so they remain in the in-app library.
- Auto-resume the last-opened book at the exact page where you stopped.
- Save per-book progress and zoom level.
- Request a **screen wake lock** while a book is open and the app is visible.
- Re-acquire wake lock when the app becomes visible again after Android/browser releases it.
- Installable PWA shell with manifest and service worker.
- Works without any backend.

## Stack

- React + TypeScript + Vite
- PDF.js for PDF rendering
- IndexedDB via `idb`
- Manual service worker for the app shell

## Development

```bash
npm install
npm run dev
```

## Production build

```bash
npm install
npm run typecheck
npm run build
```

Deploy the generated `dist/` directory to any static host that serves over **HTTPS**.

Examples:
- Vercel
- Netlify
- Cloudflare Pages
- Firebase Hosting
- GitHub Pages (with small path adjustments if needed)

## Important behavior notes

- The wake-lock feature works only in **secure contexts** (HTTPS or localhost).
- It only works while the document is **visible/active**. If the phone/browser/OS releases it, Readlo tries to request it again when the app comes back into view.
- PDFs and reading progress are stored **locally on the device/browser**, not on a server.
- Imported files and reading progress are stored separately so page turns only write lightweight metadata.
- Clearing browser storage or uninstalling the PWA may remove the library and saved progress.

## Good next features

- Continuous scroll mode
- Night/sepia reading themes
- Text extraction/search
- Highlights and notes
- Import from Files/Drive integration
- OPFS support for very large PDFs
- Optional cloud sync
