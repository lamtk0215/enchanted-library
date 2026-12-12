# THE ENCHANTED LIBRARY

> **“Your Personal World of Knowledge.”**

A private, single-user, offline-first personal magical library Progressive Web App (PWA) designed primarily for **iPhone Safari**, built with pure frontend technologies (HTML5, CSS3, Vanilla JS ES Modules, Dexie.js over IndexedDB, Web Crypto API, and optional Google Gemini Flash AI recognition).

---

## Architecture & Privacy

- **100% Client-Side**: No backend server, no Supabase/Firebase, no external database, no cloud sync, no login, and no analytics/tracking.
- **Local IndexedDB (`EnchantedLibraryDB`)**: Managed via vendored `js/vendor/dexie.mjs` across 10 object stores (`books`, `book_copies`, `book_images`, `reading_logs`, `notes`, `wishlists`, `categories`, `settings`, `achievements`, `recommendations`).
- **Strict Separation of `Book` and `BookCopy`**: One book can hold multiple physical and digital copies with independent reading progress, locations, platforms, and borrowing status. Deleting a single copy never deletes the parent book, notes, or reading logs.
- **Optional Gemini AI**: Only a single, explicitly user-submitted compressed cover image (~400px width) and recognition prompt are sent to Google Gemini when you tap **Recognize**. Your API key is stored locally in `localStorage`, never hardcoded, never logged, and never exported in backups.
- **Encrypted `.elib` Backups**: Uses the browser's Web Crypto API (`PBKDF2-SHA256`, 210,000 iterations + `AES-256-GCM` with random 16-byte salt and 12-byte IV), with pre-import snapshots and automatic transactional rollback on failure.

---

## Project Structure

```text
enchanted-library/
├── index.html
├── manifest.json
├── sw.js
├── README.md
├── assets/
│   ├── icons/ (icon.svg, icon-192.png, icon-512.png, apple-touch-icon.png)
│   ├── owl/
│   └── textures/
├── css/
│   ├── variables.css
│   ├── layout.css
│   ├── components.css
│   ├── animations.css
│   └── responsive.css
├── js/
│   ├── vendor/dexie.mjs
│   ├── app.js
│   ├── router.js
│   ├── database.js
│   ├── books.js
│   ├── copies.js
│   ├── images.js
│   ├── reading.js
│   ├── notes.js
│   ├── wishlist.js
│   ├── categories.js
│   ├── search.js
│   ├── gemini.js
│   ├── barcode.js
│   ├── backup.js
│   ├── owl.js
│   ├── achievements.js
│   ├── i18n.js
│   └── settings.js
└── tests/
    └── run-tests.mjs
```

---

## Running Locally & Deploying to GitHub Pages

### Local Preview
Serve the `enchanted-library/` directory with any static HTTP server:

```bash
cd enchanted-library
python3 -m http.server 8080
```

### GitHub Pages Deployment
1. Push the contents of `enchanted-library/` to your GitHub repository (e.g., `main` branch).
2. In GitHub: **Settings → Pages → Build and deployment → Deploy from a branch** (`main` / root).
3. Open the HTTPS GitHub Pages URL in **iPhone Safari**, tap **Share → Add to Home Screen** to install in standalone PWA mode.

---

## Known Limitations

1. **Browser-Local API Key Storage**: Client-side `localStorage` is not a server-grade secret vault. Avoid storing your Gemini API key on shared devices.
2. **Browser Storage Eviction**: IndexedDB storage is not guaranteed permanent by browsers (especially if site data is cleared). Export encrypted `.elib` backups regularly from **Workshop**.
3. **iOS Safari `BarcodeDetector`**: Native `BarcodeDetector` is not supported in all iOS Safari versions. The app automatically falls back to manual ISBN entry and camera-to-AI cover recognition.
4. **Custom Classification**: Uses a private-library classification inspired by Dewey Decimal (`000`–`900` + `UNCLASSIFIED`), not the official Hong Kong Public Libraries catalogue taxonomy.
