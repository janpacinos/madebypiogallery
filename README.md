# PIO Galleries — Google Drive Link Integration

A personal photo gallery website inspired by the concept of PicSpot. This is an original implementation and does not use PicSpot's code or branding.

## Features
- Create galleries manually by uploading photos
- Import selected images from a Google Drive folder link
- Preview Drive images and select/deselect individual photos
- Drive photos remain in Google Drive; they are not copied into local uploads
- Optional gallery password
- Shareable gallery links
- Individual photo viewing and ZIP download
- Favorites/likes
- Responsive desktop and mobile interface
- Node.js + Express backend

## Run locally in VS Code

1. Install Node.js LTS.
2. Extract the ZIP and open the folder in VS Code.
3. Open Terminal and run:

   ```bash
   npm install
   ```

4. Copy `.env.example` to `.env`.
5. Configure the Google Drive API key (instructions below).
6. Set a private `ADMIN_KEY` in `.env`.
7. Start the app:

   ```bash
   npm start
   ```

8. Visit `http://localhost:3000` and click **Admin**.

## Google Drive API setup (required for folder-link import)

This implementation uses the Google Drive API to list images from a link-shared folder.

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Create or select a Google Cloud project.
3. Open **APIs & Services → Library**.
4. Search for **Google Drive API** and enable it.
5. Open **APIs & Services → Credentials**.
6. Create an **API key**.
7. Restrict the API key:
   - Application restrictions: use HTTP referrers if your deployment has a fixed domain, or IP restrictions if using a fixed server IP.
   - API restrictions: restrict it to **Google Drive API**.
8. Copy `.env.example` to `.env` and set:

   ```env
   GOOGLE_DRIVE_API_KEY=your_actual_api_key
   ADMIN_KEY=your_long_random_admin_password
   PORT=3000
   ```

9. Restart the server after changing `.env`.

### Folder sharing requirement

The folder must be accessible without signing in:

1. Open the folder in Google Drive.
2. Click **Share**.
3. Under General access, choose **Anyone with the link**.
4. Set permission to **Viewer**.
5. Copy the folder link and paste it into PIO Galleries → Admin → Import from Google Drive.

Only image files directly inside the selected folder are listed. Nested folders are not traversed. The folder's photos must be viewable by anyone with the link. Private folders are not supported by this link-only version; private Drive access requires OAuth sign-in.

## How the Drive import works

1. Admin pastes a Google Drive folder link.
2. The backend extracts the folder ID and asks Drive API for image files in that folder.
3. The admin previews the available images and selects which to include.
4. The app creates a gallery containing Drive file references, not duplicate image uploads.
5. The gallery serves images through the Node backend using the configured API key.
6. Download-all fetches the selected Drive files and packages them into a ZIP.

Google Drive API quotas, file sharing permissions, resource keys, and download restrictions still apply. Large galleries may take longer to package into a ZIP.

## Deploying online

Vercel's filesystem is not persistent, so Vercel deployments use Supabase for gallery records. Local development continues to use `data/galleries.json`.

### Deploy to Vercel with Supabase

1. Create a Supabase project.
2. In the Supabase SQL Editor, run [`supabase/schema.sql`](./supabase/schema.sql).
3. In Vercel, open **Project Settings → Environment Variables** and add:
   - `SUPABASE_URL` — the project URL from Supabase.
   - `SUPABASE_SERVICE_ROLE_KEY` — the project service-role key. Keep it server-only; never use a `NEXT_PUBLIC_` prefix or put it in browser code.
   - `GOOGLE_DRIVE_API_KEY` — the restricted Google Drive API key.
   - `ADMIN_KEY` — a long, private value used for protected gallery actions.
4. Redeploy after setting the variables.

If Supabase is not configured, the site can still serve its homepage, but gallery API requests return a clear configuration error instead of crashing the Vercel function. Google Drive imports and published gallery data require the listed environment variables and the SQL schema.

To transfer existing local galleries, add the same Supabase variables to your local `.env` after running the schema, then run `npm run migrate:galleries` before deploying. The importer skips gallery IDs that already exist in Supabase.

Manual photo uploads to the local `uploads/` folder are only available when running locally; on Vercel, use Google Drive import. Drive-sourced photos remain in Drive and are not copied to Supabase Storage.

Never commit `.env`, service-role keys, private images, or gallery data.

## GitHub

```bash
git init
git add .
git commit -m "Add PIO Galleries with Google Drive folder import"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPOSITORY.git
git push -u origin main
```

## Customize

- `public/index.html` — page content and Admin interface
- `public/styles.css` — colors, typography and responsive layout
- `public/app.js` — frontend behavior and Drive photo selection
- `server.js` — API, Drive integration, ZIP downloads and local uploads
- `.env` — private server configuration (do not commit)

## Storage and privacy notes

- Drive-sourced images stay in their original Google Drive folder.
- The gallery stores file IDs, names, and source references.
- Anyone who can access the gallery may be able to view its photos; a gallery password adds an additional app-level gate.
- A folder set to Anyone with the link is not private. Do not use this mode for confidential photos.
- Back up `data/galleries.json` and `uploads/` when using local storage. For Vercel, back up the Supabase project.


## Branded gallery builder

The Google Drive import workflow now follows a publish-editor sequence:

1. Paste a Google Drive folder link and load its images.
2. Select the photos to include.
3. Set the gallery title and description.
4. Choose one of 13 themes: Noir, Ivory, Sage, Sand, Ocean, Rose, Midnight, Terracotta, Lavender, Forest, Slate, Champagne, or Mono.
5. Choose one of 4 layouts: Masonry, Grid, Vertical, or Horizontal.
6. Choose one of 16 cover styles and pick a cover image from the selected Drive photos.
7. Choose one of 6 typography styles: Editorial, Modern, Classic, Minimal, Bold, or Romantic.
8. Optionally set a gallery password and expiry date.
9. Publish and share the clean gallery link.

### Client gallery features
- Photo likes (gallery-wide favorite toggle)
- Individual photo downloads and download-all ZIP
- Gallery visit, download and like counters
- Gallery expiry date; expired galleries are hidden from the public gallery list and cannot be opened or downloaded
- Passwords are stored as salted scrypt hashes for newly created galleries
- The source photos remain in Google Drive; the gallery stores Drive file references and displays them through the server

### Notes
- The 13 themes, 16 cover styles and 6 typography styles are built-in visual presets in the frontend.
- Expiry is applied at the end of the selected calendar date.
- Stats are aggregate counts. Likes are currently a simple gallery-wide toggle per photo, not per-client accounts or unique visitor analytics.
- Gallery passwords protect the gallery page, but the Drive source folder itself remains shared as “Anyone with the link – Viewer” in this link-only implementation. A client who already has the original Drive folder URL can still access Drive directly.


### Password and access behavior
New gallery passwords are salted and hashed on the server. The gallery API and photo proxy check the password before returning gallery images. A password-protected gallery's cover is not exposed in the public gallery index. Because this version relies on link-shared Drive folders, the original Drive folder itself is still accessible to anyone who has its Drive link; the gallery password only gates access through PIO Galleries. To keep source photos private from direct Drive access, a future Google OAuth/private-folder integration is required.
