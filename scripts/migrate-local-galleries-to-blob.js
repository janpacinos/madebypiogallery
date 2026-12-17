const fs = require("fs");
const path = require("path");
const {get,put} = require("@vercel/blob");
require("dotenv").config({path:path.join(__dirname, "..", ".env.local")});
require("dotenv").config();

const dataPath = path.join(__dirname, "..", "data", "galleries.json");
const BLOB_READ_WRITE_TOKEN = process.env.BLOB_READ_WRITE_TOKEN;
const hasOidcAccess = Boolean(process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN);
const GALLERY_BLOB_PREFIX = "gallery-records/";

function galleryBlobPath(id) {
  return `${GALLERY_BLOB_PREFIX}${Buffer.from(String(id)).toString("base64url")}.json`;
}

async function migrate() {
  if (!BLOB_READ_WRITE_TOKEN && !hasOidcAccess) {
    throw new Error("Connect a private Vercel Blob store or set BLOB_READ_WRITE_TOKEN before migrating.");
  }
  if (!fs.existsSync(dataPath)) {
    throw new Error("Local gallery data was not found at data/galleries.json.");
  }

  const galleries = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  if (!Array.isArray(galleries)) throw new Error("Local gallery data must be a JSON array.");

  let imported = 0;
  let skipped = 0;
  for (const gallery of galleries) {
    if (typeof gallery.id !== "string" || typeof gallery.createdAt !== "string") {
      throw new Error("A local gallery is missing its ID or creation date.");
    }

    const pathname = galleryBlobPath(gallery.id);
    const existing = await get(pathname, {access:"private",useCache:false});
    if (existing) {
      skipped++;
      continue;
    }

    await put(pathname, JSON.stringify(gallery), {
      access:"private",
      contentType:"application/json"
    });
    imported++;
  }

  console.log(`Imported ${imported} galleries; skipped ${skipped} existing gallery IDs.`);
}

migrate().catch(error => {
  console.error("Vercel Blob migration failed:", error.message);
  process.exitCode = 1;
});
