const fs = require("fs");
const path = require("path");
const {createClient} = require("@supabase/supabase-js");
require("dotenv").config();

const dataPath = path.join(__dirname, "..", "data", "galleries.json");
const supabaseUrl = process.env.SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

async function migrate() {
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env before migrating.");
  }
  if (!fs.existsSync(dataPath)) {
    throw new Error("Local gallery data was not found at data/galleries.json.");
  }

  const galleries = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  if (!Array.isArray(galleries)) throw new Error("Local gallery data must be a JSON array.");

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth:{autoRefreshToken:false,persistSession:false}
  });
  let imported = 0;
  let skipped = 0;

  for (const gallery of galleries) {
    if (typeof gallery.id !== "string" || typeof gallery.createdAt !== "string") {
      throw new Error("A local gallery is missing its ID or creation date.");
    }

    const {data:existing,error:lookupError} = await supabase
      .from("gallery_records")
      .select("id")
      .eq("id", gallery.id)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (existing) {
      skipped++;
      continue;
    }

    const {error:saveError} = await supabase.rpc("save_gallery", {
      p_gallery_id:gallery.id,
      p_created_at:gallery.createdAt,
      p_data:gallery
    });
    if (saveError) throw saveError;
    imported++;
  }

  console.log(`Imported ${imported} galleries; skipped ${skipped} existing gallery IDs.`);
}

migrate().catch(error => {
  console.error("Gallery migration failed:", error.message);
  process.exitCode = 1;
});
