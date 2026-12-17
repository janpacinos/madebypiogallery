const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const archiver = require("archiver");
const {BlobPreconditionFailedError,del,get,list,put} = require("@vercel/blob");
require("dotenv").config({path:path.join(__dirname, ".env.local")});
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const DATA = path.join(ROOT, "data", "galleries.json");
const UPLOADS = path.join(ROOT, "uploads");
const IS_VERCEL = Boolean(process.env.VERCEL);
const ADMIN_KEY = process.env.ADMIN_KEY || "change-this-admin-key";
const GOOGLE_DRIVE_API_KEY = process.env.GOOGLE_DRIVE_API_KEY || "";
const BLOB_READ_WRITE_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || "";
const BLOB_STORE_ID = process.env.BLOB_STORE_ID || "";
const VERCEL_OIDC_TOKEN = process.env.VERCEL_OIDC_TOKEN || "";
const GALLERY_BLOB_PREFIX = "gallery-records/";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_THUMBNAILS = new Map();
function extractDriveFolderId(input) {
  const value = String(input || "").trim();
  if (/^[a-zA-Z0-9_-]{10,}$/.test(value)) return value;
  let url;
  try { url = new URL(value); } catch { throw new Error("Enter a valid Google Drive folder link."); }
  if (!["drive.google.com", "www.drive.google.com", "docs.google.com"].includes(url.hostname)) {
    throw new Error("Only Google Drive folder links are supported.");
  }
  const match = url.pathname.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (!match) throw new Error("The link must point to a Google Drive folder.");
  return match[1];
}
function extractDriveFolderResourceKey(input) {
  try { return new URL(String(input)).searchParams.get("resourcekey") || ""; } catch { return ""; }
}
function highResolutionThumbnailUrl(thumbnailUrl) {
  const url = new URL(thumbnailUrl);
  if (url.hostname.endsWith(".googleusercontent.com")) {
    const sizeSuffix = /=(?:s\d+|w\d+(?:-h\d+)?)(?:-[a-z0-9-]+)?$/i;
    url.pathname = sizeSuffix.test(url.pathname)
      ? url.pathname.replace(sizeSuffix, "=w2560-h2560")
      : `${url.pathname}=w2560-h2560`;
  }
  return url.toString();
}
function driveThumbnailSourceUrl(photo, quality) {
  if (quality === "medium") {
    const params = new URLSearchParams({id: photo.fileId || photo.id, sz: "w1200"});
    if (photo.resourceKey) params.set("resourcekey", photo.resourceKey);
    return `https://drive.google.com/thumbnail?${params}`;
  }
  if (quality === "original") {
    return photo.thumbnailOriginalUrl || photo.thumbnailFallbackUrl || photo.thumbnailUrl;
  }
  return highResolutionThumbnailUrl(photo.thumbnailSourceUrl || photo.thumbnailUrl);
}
function driveThumbnailProxyUrl(fileId, quality) {
  return `/api/drive/thumbnail/${encodeURIComponent(fileId)}${quality ? `?quality=${quality}` : ""}`;
}
function galleryThumbnailProxyUrl(galleryId, photoId, quality) {
  return `/api/gallery/${galleryId}/photo/${encodeURIComponent(photoId)}?quality=${quality}`;
}
function pipeWebStream(body, res) {
  const {Readable, pipeline}=require("stream");
  return new Promise(resolve => {
    pipeline(Readable.fromWeb(body), res, error => {
      if (error && !res.destroyed && !res.headersSent) {
        res.status(502).send("Google Drive image stream was interrupted.");
      }
      resolve();
    });
  });
}
async function fetchDriveThumbnail(url) {
  let currentUrl = url;
  for (let redirects = 0; redirects <= 3; redirects++) {
    const parsedUrl = new URL(currentUrl);
    const host = parsedUrl.hostname.toLowerCase();
    const allowedHost = parsedUrl.protocol === "https:" && !parsedUrl.port && !parsedUrl.username && !parsedUrl.password
      && (host === "drive.google.com"
      ? parsedUrl.pathname === "/thumbnail"
      : host === "googleusercontent.com" || host.endsWith(".googleusercontent.com"));
    if (!allowedHost) throw new Error("Google Drive returned an unsupported image URL.");

    const response = await fetch(parsedUrl, {redirect:"manual"});
    if (![301,302,303,307,308].includes(response.status)) return response;
    const location = response.headers.get("location");
    if (!location) return response;
    if (response.body) await response.body.cancel();
    if (redirects === 3) throw new Error("Google Drive redirected the image too many times.");
    currentUrl = new URL(location, parsedUrl).toString();
  }
  throw new Error("Google Drive image request did not complete.");
}
async function streamDriveThumbnail(photo, quality, res) {
  const url = driveThumbnailSourceUrl(photo, quality);
  if (!url) return res.status(404).send("Photo thumbnail unavailable.");
  const upstream = await fetchDriveThumbnail(url);
  if (!upstream.ok) {
    if (upstream.body) await upstream.body.cancel();
    return res.status(502).send(`Google Drive thumbnail request failed (HTTP ${upstream.status}).`);
  }
  const contentType = upstream.headers.get("content-type") || "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    if (upstream.body) await upstream.body.cancel();
    return res.status(502).send("Google Drive did not return an image thumbnail.");
  }
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "private, max-age=300");
  return pipeWebStream(upstream.body, res);
}
async function driveListFolder(folderId, folderResourceKey = "") {
  if (!GOOGLE_DRIVE_API_KEY) {
    const message = IS_VERCEL
      ? "Google Drive is not configured. Add GOOGLE_DRIVE_API_KEY to this Vercel project's Environment Variables, then redeploy."
      : "Google Drive is not configured. Add GOOGLE_DRIVE_API_KEY to your .env file.";
    const err = new Error(message);
    err.status = 503; throw err;
  }
  const all = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      key: GOOGLE_DRIVE_API_KEY,
      q: `'${folderId}' in parents and trashed = false`,
      pageSize: "1000",
      orderBy: "name",
      fields: "nextPageToken,files(id,name,mimeType,thumbnailLink,webViewLink,size,resourceKey)"
    });
    if (pageToken) params.set("pageToken", pageToken);
    params.set("supportsAllDrives", "true");
    params.set("includeItemsFromAllDrives", "true");
    const headers = {};
    if (folderResourceKey) headers["X-Goog-Drive-Resource-Keys"] = `${folderId}/${folderResourceKey}`;
    const response = await fetch(`${DRIVE_API}/files?${params}`, {headers});
    const data = await response.json().catch(()=>({}));
    if (!response.ok) {
      const message = data.error?.message || "Google Drive could not list this folder.";
      const err = new Error(message); err.status = response.status; throw err;
    }
    all.push(...(data.files || []));
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return all.filter(f => f.mimeType && f.mimeType.startsWith("image/")).map(f => {
    const thumbnailOriginalUrl = f.thumbnailLink || `https://drive.google.com/thumbnail?id=${encodeURIComponent(f.id)}&sz=w1200`;
    const thumbnailSourceUrl = highResolutionThumbnailUrl(thumbnailOriginalUrl);
    const photo = {id:f.id, resourceKey:f.resourceKey || null, thumbnailSourceUrl, thumbnailOriginalUrl};
    DRIVE_THUMBNAILS.set(f.id, photo);
    while (DRIVE_THUMBNAILS.size > 5000) DRIVE_THUMBNAILS.delete(DRIVE_THUMBNAILS.keys().next().value);
    return {
      id: f.id, name: f.name, mimeType: f.mimeType, size: f.size || null,
      thumbnailUrl: driveThumbnailProxyUrl(f.id),
      thumbnailFallbackUrl: driveThumbnailProxyUrl(f.id, "original"),
      thumbnailSourceUrl,
      thumbnailOriginalUrl,
      driveUrl: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view`,
      resourceKey: f.resourceKey || null
    };
  });
}


if (!IS_VERCEL) {
  for (const dir of [path.dirname(DATA), UPLOADS]) fs.mkdirSync(dir, {recursive:true});
  if (!fs.existsSync(DATA)) fs.writeFileSync(DATA, "[]");
}
app.use(express.json({limit:"2mb"}));
app.use(express.static(path.join(ROOT,"public")));
app.use("/uploads", express.static(UPLOADS));

const storage = multer.diskStorage({
  destination: (_,__,cb)=>cb(null,UPLOADS),
  filename: (_,file,cb)=>cb(null,Date.now()+"-"+crypto.randomBytes(5).toString("hex")+path.extname(file.originalname).toLowerCase())
});
const upload = multer({storage, limits:{fileSize:30*1024*1024}, fileFilter:(_,f,cb)=>{
  cb(null, /^image\/(jpeg|png|webp|gif|heic|heif)$/.test(f.mimetype));
}});
const readLocal = ()=>JSON.parse(fs.readFileSync(DATA,"utf8"));
const writeLocal = data=>fs.writeFileSync(DATA,JSON.stringify(data,null,2));
function storageUnavailable(message) {
  const error = new Error(message);
  error.status = 503;
  return error;
}
function useBlobStorage() {
  const hasBlobAccess = Boolean(BLOB_READ_WRITE_TOKEN || (BLOB_STORE_ID && VERCEL_OIDC_TOKEN));
  if (hasBlobAccess) return true;
  if (IS_VERCEL) {
    throw storageUnavailable("Private Vercel Blob storage is not connected. Create a private Blob store and connect it to this Vercel project.");
  }
  if (BLOB_STORE_ID || VERCEL_OIDC_TOKEN) {
    throw storageUnavailable("Vercel Blob authentication is incomplete. Connect the store or set BLOB_READ_WRITE_TOKEN.");
  }
  return false;
}
function galleryBlobPath(id) {
  return `${GALLERY_BLOB_PREFIX}${Buffer.from(String(id)).toString("base64url")}.json`;
}
async function readBlobGallery(pathname) {
  const result = await get(pathname, {access:"private",useCache:false});
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const gallery = JSON.parse(await new Response(result.stream).text());
  return {gallery,etag:result.blob.etag};
}
async function listBlobGalleries() {
  const galleries = [];
  let cursor;
  let hasMore = true;
  while (hasMore) {
    const page = await list({prefix:GALLERY_BLOB_PREFIX,cursor});
    for (const blob of page.blobs) {
      const record = await readBlobGallery(blob.pathname);
      if (record) galleries.push(record.gallery);
    }
    hasMore = page.hasMore;
    cursor = page.cursor;
  }
  return galleries;
}
async function updateBlobGallery(id, update) {
  const pathname = galleryBlobPath(id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await readBlobGallery(pathname);
    if (!current) return null;
    const {gallery,result} = update(current.gallery);
    try {
      await put(pathname, JSON.stringify(gallery), {
        access:"private",
        contentType:"application/json",
        ifMatch:current.etag
      });
      return {gallery,result};
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError) || attempt === 4) throw error;
    }
  }
  throw new Error("Gallery update could not be saved.");
}
async function listGalleries() {
  if (useBlobStorage()) return listBlobGalleries();
  return readLocal();
}
async function getGallery(id) {
  if (useBlobStorage()) return (await readBlobGallery(galleryBlobPath(id)))?.gallery || null;
  return readLocal().find(gallery => gallery.id === id) || null;
}
async function saveGallery(gallery) {
  if (useBlobStorage()) {
    const pathname = galleryBlobPath(gallery.id);
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await readBlobGallery(pathname);
      const data = current ? {
        ...gallery,
        views:current.gallery.views ?? gallery.views ?? 0,
        downloads:current.gallery.downloads ?? gallery.downloads ?? 0,
        likes:current.gallery.likes ?? gallery.likes ?? []
      } : gallery;
      try {
        await put(pathname, JSON.stringify(data), {
          access:"private",
          contentType:"application/json",
          allowOverwrite:true,
          ...(current ? {ifMatch:current.etag} : {})
        });
        return;
      } catch (error) {
        if (!(error instanceof BlobPreconditionFailedError) || attempt === 4) throw error;
      }
    }
    throw new Error("Gallery could not be saved.");
  }
  const galleries = readLocal();
  const index = galleries.findIndex(item => item.id === gallery.id);
  if (index === -1) galleries.unshift(gallery);
  else galleries[index] = gallery;
  writeLocal(galleries);
}
async function deleteGalleryRecord(id) {
  if (useBlobStorage()) {
    await del(galleryBlobPath(id));
    return;
  }
  writeLocal(readLocal().filter(gallery => gallery.id !== id));
}
async function incrementGalleryCounter(id, counter) {
  if (!["views","downloads"].includes(counter)) throw new Error("Invalid gallery counter.");
  if (useBlobStorage()) {
    const update = await updateBlobGallery(id, gallery => {
      gallery[counter] = (gallery[counter] || 0) + 1;
      return {gallery,result:null};
    });
    return update?.gallery || null;
  }
  const gallery = await getGallery(id);
  if (!gallery) return null;
  gallery[counter] = (gallery[counter] || 0) + 1;
  await saveGallery(gallery);
  return gallery;
}
async function toggleGalleryLike(id, photoId) {
  if (useBlobStorage()) {
    const update = await updateBlobGallery(id, gallery => {
      gallery.likes ||= [];
      const liked = !gallery.likes.includes(photoId);
      gallery.likes = liked
        ? [...gallery.likes, photoId]
        : gallery.likes.filter(existingId => existingId !== photoId);
      return {gallery,result:{liked,likes:gallery.likes.length}};
    });
    return update ? {...update.result,gallery:update.gallery} : null;
  }
  const gallery = await getGallery(id);
  if (!gallery) return null;
  gallery.likes ||= [];
  const liked = !gallery.likes.includes(photoId);
  gallery.likes = liked
    ? [...gallery.likes, photoId]
    : gallery.likes.filter(id => id !== photoId);
  await saveGallery(gallery);
  return {gallery,liked,likes:gallery.likes.length};
}
const isExpired = g => {
  if (!g.expiresAt) return false;
  const expiry = /^\d{4}-\d{2}-\d{2}$/.test(g.expiresAt) ? new Date(`${g.expiresAt}T23:59:59`) : new Date(g.expiresAt);
  return expiry.getTime() < Date.now();
};
const cleanStats = g => ({views:g.views||0, downloads:g.downloads||0, likes:(g.likes||[]).length});
const hashGalleryPassword = value => {
  if (!value) return null;
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(value), salt, 64).toString("hex");
  return `${salt}:${hash}`;
};
const verifyGalleryPassword = (g, value) => {
  if (g.passwordHash) {
    const [salt, expected] = g.passwordHash.split(":");
    const actual = crypto.scryptSync(String(value || ""), salt, 64);
    const expectedBuffer = Buffer.from(expected, "hex");
    return actual.length === expectedBuffer.length && crypto.timingSafeEqual(actual, expectedBuffer);
  }
  return !g.password || String(value || "") === g.password; // supports galleries created by older versions
};
const admin = (req,res,next)=>{
  const key=req.headers["x-admin-key"] || req.query.key;
  if(key!==ADMIN_KEY) return res.status(401).json({error:"Admin key required"});
  next();
};

app.get("/api/admin/check",admin,(req,res)=>res.json({ok:true}));
// Link-based Google Drive import. The source folder and its images must be link-shared.
app.get("/api/drive/thumbnail/:fileId", async (req,res) => {
  const photo = DRIVE_THUMBNAILS.get(req.params.fileId);
  if (!photo) return res.status(404).send("Photo thumbnail is no longer available. Preview the folder again.");
  const quality = req.query.quality || "hd";
  if (!["hd","medium","original"].includes(quality)) return res.status(400).send("Choose a valid thumbnail quality.");
  try {
    return await streamDriveThumbnail(photo, quality, res);
  } catch (err) {
    return res.status(502).send(err.message);
  }
});
app.post("/api/drive/preview", async (req,res) => {
  try {
    const folderId = extractDriveFolderId(req.body?.folderUrl);
    const folderResourceKey = extractDriveFolderResourceKey(req.body?.folderUrl);
    const photos = await driveListFolder(folderId, folderResourceKey);
    const previewPhotos = photos.map(({thumbnailSourceUrl, thumbnailOriginalUrl, ...photo}) => photo);
    res.json({folderId, photos:previewPhotos, count:photos.length});
  } catch (err) {
    res.status(err.status || 400).json({error: err.message});
  }
});
app.post("/api/galleries/from-drive", async (req,res) => {
  try {
    const {
      title, author="", description="", password="", folderUrl, photoIds=[],
      theme="noir", layout="masonry", coverStyle="full-bleed", typeStyle="editorial",
      gridStyle="vertical", thumbnailSize="regular", gridSpacing="regular",
      navigationStyle="text", allowDownloads=true, allowLikes=true, coverPhotoId="", expiresAt=""
    } = req.body || {};
    if (typeof title !== "string" || !title.trim()) return res.status(400).json({error:"Gallery title is required."});
    if (title.length > 160 || String(author).length > 160 || String(description).length > 2000 || String(password).length > 256) {
      return res.status(400).json({error:"One or more gallery fields are too long."});
    }
    if (!Array.isArray(photoIds) || !photoIds.length || photoIds.some(id => typeof id !== "string") || new Set(photoIds).size !== photoIds.length) {
      return res.status(400).json({error:"Select one or more valid photos."});
    }
    const allowedThemes = new Set(["noir","ivory","sage","sand","ocean","rose","midnight","terracotta","clay","lavender","forest","slate","champagne","mono"]);
    const allowedLayouts = new Set(["masonry","grid","vertical","horizontal"]);
    const allowedCovers = new Set(["full-bleed","centered","minimal","editorial","split","framed","overlay","soft","poster","classic","cinematic","gallery","magazine","bordered","panorama","type-only"]);
    const allowedTypes = new Set(["editorial","modern","classic","minimal","bold","romantic"]);
    const allowedGridStyles = new Set(["vertical","horizontal"]);
    const allowedThumbnailSizes = new Set(["regular","large"]);
    const allowedGridSpacings = new Set(["regular","large"]);
    const allowedNavigationStyles = new Set(["text","icon"]);
    if (!allowedThemes.has(theme) || !allowedLayouts.has(layout) || !allowedCovers.has(coverStyle) || !allowedTypes.has(typeStyle)
      || !allowedGridStyles.has(gridStyle) || !allowedThumbnailSizes.has(thumbnailSize) || !allowedGridSpacings.has(gridSpacing)
      || !allowedNavigationStyles.has(navigationStyle) || typeof allowDownloads !== "boolean" || typeof allowLikes !== "boolean") {
      return res.status(400).json({error:"Choose a valid gallery design."});
    }
    const folderId = extractDriveFolderId(folderUrl);
    const folderResourceKey = extractDriveFolderResourceKey(folderUrl);
    const available = await driveListFolder(folderId, folderResourceKey);
    const selected = available.filter(p => photoIds.includes(p.id));
    if (selected.length !== photoIds.length) return res.status(400).json({error:"Some selected photos are no longer available in that folder. Preview it again and retry."});
    const g = {
      id: crypto.randomBytes(6).toString("hex"),
      title: title.trim(), author: String(author).trim(), description, passwordHash: hashGalleryPassword(password),
      createdAt: new Date().toISOString(),
      source: "google-drive", driveFolderId: folderId,
      theme, layout, coverStyle, typeStyle, gridStyle, thumbnailSize, gridSpacing, navigationStyle,
      allowDownloads, allowLikes,
      expiresAt: expiresAt || null,
      views: 0, downloads: 0,
      photos: selected.map(p => ({
        id: p.id, name: p.name, source: "google-drive",
        fileId: p.id, mimeType: p.mimeType, thumbnailUrl: p.thumbnailSourceUrl, thumbnailFallbackUrl: p.thumbnailOriginalUrl,
        url: `/api/drive/photo/${encodeURIComponent(p.id)}${p.resourceKey ? `?resourceKey=${encodeURIComponent(p.resourceKey)}` : ""}`,
        driveUrl: p.driveUrl, resourceKey: p.resourceKey || null,
        uploadedAt: new Date().toISOString()
      })),
      likes: []
    };
    const coverPhoto = g.photos.find(p => p.id === coverPhotoId) || g.photos[0];
    g.coverPhotoId = coverPhoto?.id || "";
    g.cover = coverPhoto?.url || "";
    await saveGallery(g);
    res.json(g);
  } catch (err) {
    res.status(err.status || 400).json({error: err.message});
  }
});
app.get("/api/galleries",async(req,res)=>{
  try {
    const isAdmin = (req.headers["x-admin-key"] || req.query.key) === ADMIN_KEY;
    const items=(await listGalleries()).filter(g=>isAdmin || !isExpired(g)).map(g=>{
      const coverPhoto=g.photos.find(p=>p.id===g.coverPhotoId) || g.photos[0];
      const passwordProtected=!!(g.passwordHash||g.password);
      return {
        id:g.id,title:g.title,description:g.description,
        cover:passwordProtected||!coverPhoto?null:`/api/gallery/${g.id}/photo/${encodeURIComponent(coverPhoto.id)}`,
        coverFallback:!passwordProtected&&coverPhoto?.source==="google-drive"?galleryThumbnailProxyUrl(g.id, coverPhoto.id, "medium"):null,
        coverFallbackFinal:!passwordProtected&&coverPhoto?.source==="google-drive"?galleryThumbnailProxyUrl(g.id, coverPhoto.id, "original"):null,
        createdAt:g.createdAt,
        count:g.photos.length,passwordProtected,expiresAt:g.expiresAt||null,
        stats:cleanStats(g),theme:g.theme||"noir",layout:g.layout||"masonry",expired:isExpired(g)
      };
    });
    res.json(items);
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});
app.get("/api/gallery/:id",async(req,res)=>{
  try {
    const gallery=await getGallery(req.params.id);
    if(!gallery) return res.status(404).json({error:"Gallery not found"});
    if(isExpired(gallery)) return res.status(410).json({error:"This gallery has expired."});
    if(!verifyGalleryPassword(gallery, req.query.password)) return res.status(403).json({passwordRequired:true});
    const g=await incrementGalleryCounter(gallery.id,"views");
    if(!g) return res.status(404).json({error:"Gallery not found"});
    const safePhotos = g.photos.map(p=>({...p,url:`/api/gallery/${g.id}/photo/${encodeURIComponent(p.id)}${g.passwordHash||g.password?`?password=${encodeURIComponent(req.query.password||"")}`:""}`}));
    res.json({...g,photos:safePhotos,password:undefined,passwordHash:undefined,stats:cleanStats(g)});
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});
app.post("/api/galleries",admin,async(req,res)=>{
  const {title,description="",password="",theme="noir",layout="masonry",coverStyle="full-bleed",typeStyle="editorial",expiresAt=""}=req.body || {};
  if(!title?.trim()) return res.status(400).json({error:"Gallery title is required"});
  const g={id:crypto.randomBytes(6).toString("hex"),title:title.trim(),description,passwordHash:hashGalleryPassword(password),
    theme,layout,coverStyle,typeStyle,expiresAt:expiresAt||null,
    createdAt:new Date().toISOString(),photos:[],likes:[],views:0,downloads:0};
  try {
    await saveGallery(g);
    res.json(g);
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});
const uploadPhotos = upload.array("photos",100);
app.post("/api/gallery/:id/photos",admin,(req,res,next)=>{
  if (IS_VERCEL) return res.status(501).json({error:"Photo uploads are not supported on Vercel yet. Import photos from Google Drive instead."});
  uploadPhotos(req,res,next);
},async(req,res)=>{
  try {
    const g=await getGallery(req.params.id);
    if(!g) return res.status(404).json({error:"Gallery not found"});
    const added=(req.files||[]).map(f=>({id:crypto.randomBytes(6).toString("hex"),name:f.originalname,
      file:f.filename,url:"/uploads/"+f.filename,uploadedAt:new Date().toISOString()}));
    g.photos.push(...added); if(!g.cover && added[0]) {g.cover=added[0].url;g.coverPhotoId=added[0].id;}
    await saveGallery(g);
    res.json({photos:added});
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});
app.post("/api/gallery/:id/like/:photoId",async(req,res)=>{
  try {
    const g=await getGallery(req.params.id);
    if(!g) return res.status(404).json({error:"Gallery not found"});
    if(isExpired(g)) return res.status(410).json({error:"This gallery has expired."});
    if(g.allowLikes===false) return res.status(403).json({error:"Likes are disabled for this gallery."});
    if(!verifyGalleryPassword(g, req.query.password)) return res.status(403).json({passwordRequired:true});
    const result=await toggleGalleryLike(g.id,req.params.photoId);
    if(!result) return res.status(404).json({error:"Gallery not found"});
    res.json({liked:result.liked,likes:result.likes});
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});


app.get("/api/gallery/:id/photo/:photoId", async (req,res) => {
  try {
    const g=await getGallery(req.params.id);
    if(!g) return res.status(404).send("Gallery not found.");
    if(isExpired(g)) return res.status(410).send("This gallery has expired.");
    if(!verifyGalleryPassword(g, req.query.password)) return res.status(403).send("Password required.");
    const photo=g.photos.find(x=>x.id===req.params.photoId);
    if(!photo) return res.status(404).send("Photo not found.");
    const quality = req.query.quality || "hd";
    if(!["hd","medium","original"].includes(quality)) return res.status(400).send("Choose a valid thumbnail quality.");
    if(photo.file) {
      res.setHeader("Cache-Control","private, max-age=300");
      return res.sendFile(path.join(UPLOADS,photo.file));
    }
    if(photo.thumbnailUrl) return await streamDriveThumbnail(photo, quality, res);
    if(photo.fileId && GOOGLE_DRIVE_API_KEY) {
      const params=new URLSearchParams({key:GOOGLE_DRIVE_API_KEY,alt:"media",supportsAllDrives:"true"});
      const headers={};
      if(photo.resourceKey) headers["X-Goog-Drive-Resource-Keys"]=`${photo.fileId}/${photo.resourceKey}`;
      const upstream=await fetch(`${DRIVE_API}/files/${encodeURIComponent(photo.fileId)}?${params}`,{headers,redirect:"follow"});
      if(!upstream.ok) return res.status(upstream.status).send("Unable to retrieve this Drive photo.");
      res.setHeader("Content-Type",upstream.headers.get("content-type")||"application/octet-stream");
      res.setHeader("Cache-Control","private, max-age=300");
      return await pipeWebStream(upstream.body, res);
    }
    return res.status(404).send("Photo source unavailable.");
  } catch(err) { res.status(err.status || 500).send(err.message); }
});
app.get("/api/gallery/:id/photo/:photoId/download", async (req,res) => {
  try {
    const g=await getGallery(req.params.id);
    if(!g) return res.status(404).send("Gallery not found.");
    if(isExpired(g)) return res.status(410).send("This gallery has expired.");
    if(!verifyGalleryPassword(g, req.query.password)) return res.status(403).send("Password required.");
    const photo=g.photos.find(x=>x.id===req.params.photoId);
    if(!photo) return res.status(404).send("Photo not found.");
    if(!await incrementGalleryCounter(g.id,"downloads")) return res.status(404).send("Gallery not found.");
    if(photo.file) return res.download(path.join(UPLOADS,photo.file),photo.name);
    if(photo.fileId && GOOGLE_DRIVE_API_KEY) {
      const params=new URLSearchParams({key:GOOGLE_DRIVE_API_KEY,alt:"media",supportsAllDrives:"true"});
      const headers={};
      if(photo.resourceKey) headers["X-Goog-Drive-Resource-Keys"]=`${photo.fileId}/${photo.resourceKey}`;
      const upstream=await fetch(`${DRIVE_API}/files/${encodeURIComponent(photo.fileId)}?${params}`,{headers,redirect:"follow"});
      if(!upstream.ok) return res.status(upstream.status).send("Unable to download this Drive photo.");
      res.setHeader("Content-Type",upstream.headers.get("content-type")||"application/octet-stream");
      res.setHeader("Content-Disposition",`attachment; filename*=UTF-8''${encodeURIComponent(photo.name)}`);
      const {Readable}=require("stream"); return Readable.fromWeb(upstream.body).pipe(res);
    }
    return res.status(404).send("Photo source unavailable.");
  } catch(err) { res.status(err.status || 500).send(err.message); }
});
app.delete("/api/gallery/:id/photo/:photoId",admin,async(req,res)=>{
  try {
    const g=await getGallery(req.params.id);
    if(!g) return res.status(404).json({error:"Gallery not found"});
    const p=g.photos.find(x=>x.id===req.params.photoId);
    if(p?.file){try{fs.unlinkSync(path.join(UPLOADS,p.file))}catch{}}
    g.photos=g.photos.filter(x=>x.id!==req.params.photoId);
    await saveGallery(g);
    res.json({ok:true});
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});
app.delete("/api/gallery/:id",admin,async(req,res)=>{
  try {
    const g=await getGallery(req.params.id);
    if(!g) return res.status(404).json({error:"Gallery not found"});
    g.photos.forEach(p=>{if(p.file){try{fs.unlinkSync(path.join(UPLOADS,p.file))}catch{}}});
    await deleteGalleryRecord(g.id);
    res.json({ok:true});
  } catch (err) {
    res.status(err.status || 500).json({error:err.message});
  }
});
app.get("/api/gallery/:id/download-all",async(req,res)=>{
  let g;
  try {
    g=await getGallery(req.params.id);
    if(!g) return res.status(404).end();
    if(isExpired(g)) return res.status(410).send("This gallery has expired.");
    if(g.allowDownloads===false) return res.status(403).send("Downloads are disabled for this gallery.");
    if(!verifyGalleryPassword(g, req.query.password)) return res.status(403).send("Password required");
    g=await incrementGalleryCounter(g.id,"downloads");
    if(!g) return res.status(404).end();
  } catch (err) {
    return res.status(err.status || 500).send(err.message);
  }
  res.attachment((g.title||"gallery").replace(/[^a-z0-9-_]/gi,"-")+".zip");
  const archive=archiver("zip",{zlib:{level:8}});
  archive.on("error",err=>res.status(500).end());
  archive.pipe(res);
  (async()=>{
    for (const p of g.photos) {
      if (p.source === "google-drive" || p.fileId) {
        if (!GOOGLE_DRIVE_API_KEY) continue;
        const params = new URLSearchParams({key:GOOGLE_DRIVE_API_KEY,alt:"media",supportsAllDrives:"true"});
        const headers = {};
        if (p.resourceKey) headers["X-Goog-Drive-Resource-Keys"] = `${p.fileId}/${p.resourceKey}`;
        const upstream = await fetch(`${DRIVE_API}/files/${encodeURIComponent(p.fileId)}?${params}`,{headers,redirect:"follow"});
        if (upstream.ok && upstream.body) {
          const {Readable} = require("stream");
          archive.append(Readable.fromWeb(upstream.body),{name:p.name});
        }
      } else {
        const file=path.join(UPLOADS,p.file);
        if(fs.existsSync(file)) archive.file(file,{name:p.name});
      }
    }
    archive.finalize();
  })().catch(err=>{console.error("ZIP creation failed:",err);archive.abort();if(!res.headersSent)res.status(500).end("Could not build ZIP");});
});
app.get("*",(req,res)=>res.sendFile(path.join(ROOT,"public","index.html")));
app.listen(PORT,()=>console.log(`Gallery running at http://localhost:${PORT}`));
