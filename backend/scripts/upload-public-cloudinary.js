// Upload public static images only. Private albums and message media must never
// pass through this script. Reruns are safe and the manifest is written last.
require("../config");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const root = path.join(__dirname, "../public");
const manifestPath = path.join(__dirname, "../data/cloudinary-public-assets.json");
const { CLOUDINARY_CLOUD_NAME: cloud, CLOUDINARY_API_KEY: key, CLOUDINARY_API_SECRET: secret } = process.env;
if (!cloud || !key || !secret) throw new Error("Cloudinary credentials are missing");

function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const p = path.join(dir, entry.name);
    return entry.isDirectory() ? filesIn(p) : /\.(png|jpe?g|webp|gif)$/i.test(entry.name) ? [p] : [];
  });
}
async function main() {
  const manifest = {};
  const files = filesIn(root);
  for (const [index, file] of files.entries()) {
    const relative = path.relative(root, file).split(path.sep).join("/");
    const digest = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const publicId = "dateza/public/" + relative.replace(/[^a-zA-Z0-9/_-]/g, "_") + "-" + digest.slice(0, 16);
    const timestamp = Math.floor(Date.now() / 1000);
    const params = { overwrite: "false", public_id: publicId, timestamp: String(timestamp) };
    const signature = crypto.createHash("sha1").update(Object.keys(params).sort().map(k => `${k}=${params[k]}`).join("&") + secret).digest("hex");
    const form = new FormData();
    for (const [name, value] of Object.entries(params)) form.append(name, value);
    form.append("api_key", key);
    form.append("signature", signature);
    form.append("file", new Blob([fs.readFileSync(file)]), path.basename(file));
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/image/upload`, { method: "POST", body: form });
    if (!response.ok) throw new Error(`Upload failed for ${relative}: HTTP ${response.status}`);
    const result = await response.json();
    if (!result.secure_url || result.public_id !== publicId || !result.secure_url.startsWith("https://res.cloudinary.com/")) {
      throw new Error(`Unexpected response for ${relative}`);
    }
    const verification = await fetch(result.secure_url, { method: "HEAD" });
    if (!verification.ok) throw new Error(`CDN verification failed for ${relative}: HTTP ${verification.status}`);
    manifest["/public/" + relative] = result.secure_url;
    console.log(`Verified ${index + 1}/${files.length}: ${relative}`);
  }
  fs.writeFileSync(manifestPath + ".tmp", JSON.stringify(manifest, null, 2) + "\n");
  fs.renameSync(manifestPath + ".tmp", manifestPath);
  console.log(`Saved manifest for ${files.length} public images.`);
}
main().catch(err => { console.error(err.message); process.exitCode = 1; });
