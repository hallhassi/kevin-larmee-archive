export function generateCloudflareWorkerCode(firebaseProjectId: string, ownerEmail: string): string {
  return `// Cloudflare Worker: Firebase-authenticated R2 Upload & Delete Proxy
// Writes flat content-hashed keys while preserving original nested paths & special characters
// in R2 customMetadata (x-amz-meta / customMetadata).
//
// Bindings required in wrangler.toml:
//   [[r2_buckets]]
//   binding = "DRAWINGS_BUCKET"
//   bucket_name = "your-drawings-bucket"
//
// Free Tier limits: 100,000 Worker requests/day, 10 GB R2 storage, 1M Class A ops, 10M Class B ops ($0).

const FIREBASE_PROJECT_ID = "${firebaseProjectId}";
const ALLOWED_OWNER_EMAIL = "${ownerEmail}";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Original-Path, X-Original-Filename",
};

function base64UrlToBytes(str) {
  const pad = "=".repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function verifyFirebaseIdToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed JWT");
  const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) throw new Error("Invalid audience");
  if (payload.iss !== \`https://securetoken.google.com/\${FIREBASE_PROJECT_ID}\`) throw new Error("Invalid issuer");
  if (!payload.exp || payload.exp < now) throw new Error("Token expired");
  if (!payload.email_verified) throw new Error("Unverified email");
  if (ALLOWED_OWNER_EMAIL && payload.email !== ALLOWED_OWNER_EMAIL) throw new Error("Unauthorized owner");

  const jwksRes = await fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
    { cf: { cacheTtl: 3600 } }
  );
  const { keys } = await jwksRes.json();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Signing key not found");

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    base64UrlToBytes(parts[2]),
    new TextEncoder().encode(\`\${parts[0]}.\${parts[1]}\`)
  );
  if (!valid) throw new Error("Invalid JWT signature");
  return payload;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const authHeader = request.headers.get("Authorization") || "";
    const token = authHeader.replace(/^Bearer\\s+/i, "").trim();
    if (!token) {
      return new Response("Missing Bearer token", { status: 401, headers: CORS_HEADERS });
    }

    try {
      await verifyFirebaseIdToken(token);
    } catch (err) {
      return new Response(\`Auth failed: \${err.message}\`, { status: 403, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const key = url.pathname.replace(/^\\/+/, "");
    if (!key || !key.startsWith("drawings/")) {
      return new Response("Key must start with drawings/", { status: 400, headers: CORS_HEADERS });
    }

    if (request.method === "PUT") {
      const originalPath = request.headers.get("X-Original-Path") || "";
      const originalFilename = request.headers.get("X-Original-Filename") || "";
      await env.DRAWINGS_BUCKET.put(key, request.body, {
        httpMetadata: {
          contentType: request.headers.get("Content-Type") || "application/octet-stream",
          cacheControl: "public, max-age=31536000, immutable",
        },
        customMetadata: {
          originalPath,
          originalFilename,
        },
      });
      return new Response(JSON.stringify({ ok: true, key }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    if (request.method === "DELETE") {
      await env.DRAWINGS_BUCKET.delete(key);
      return new Response(JSON.stringify({ ok: true, deleted: key }), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      });
    }

    return new Response("Method not allowed", { status: 405, headers: CORS_HEADERS });
  },
};
`;
}

export function generateWranglerToml(): string {
  return `name = "drawing-archive-r2-worker"
main = "worker.js"
compatibility_date = "2025-12-01"

[[r2_buckets]]
binding = "DRAWINGS_BUCKET"
bucket_name = "drawing-archive"
`;
}

export function generateBulkCliScript(): string {
  return `#!/usr/bin/env node
/**
 * Bulk 9 GB Drawing Archive -> Cloudflare R2 Uploader + Manifest Generator
 *
 * Flattens nested directories into content-hashed R2 keys (drawings/<sha256-20>.<ext>),
 * writes verbatim percent-encoded original paths & special-character filenames (like '?')
 * into R2 Custom Metadata (x-amz-meta-original-path & x-amz-meta-original-filename),
 * and outputs archive-manifest.json which you can import directly in the app.
 *
 * Prerequisites:
 *   npm install @aws-sdk/client-s3
 *
 * Usage:
 *   R2_ACCOUNT_ID=... R2_ACCESS_KEY_ID=... R2_SECRET_ACCESS_KEY=... R2_BUCKET=drawing-archive \\
 *     node bulk-ingest-r2.mjs /path/to/your/drawings-folder
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { S3Client, PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";

const ROOT_DIR = process.argv[2];
if (!ROOT_DIR) {
  console.error("Usage: node bulk-ingest-r2.mjs <folder-path>");
  process.exit(1);
}

const IMAGE_RE = /\\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i;
const MIME_MAP = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
};

const s3 = new S3Client({
  region: "auto",
  endpoint: \`https://\${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com\`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

const BUCKET = process.env.R2_BUCKET || "drawing-archive";

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (IMAGE_RE.test(entry.name)) out.push(full);
  }
  return out;
}

const files = walk(ROOT_DIR).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
console.log(\`Found \${files.length} drawings to ingest.\`);

const manifest = [];
let totalBytes = 0;

for (let i = 0; i < files.length; i++) {
  const fullPath = files[i];
  const originalPath = path.relative(ROOT_DIR, fullPath).split(path.sep).join("/");
  const originalFilename = path.basename(fullPath);
  const directoryPath = path.dirname(originalPath) === "." ? "" : path.dirname(originalPath);
  const buf = fs.readFileSync(fullPath);
  totalBytes += buf.byteLength;

  const sha256 = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 20);
  const extRaw = path.extname(originalFilename).toLowerCase();
  const safeExt = extRaw.replace(/[^a-z0-9]/g, "") || "jpg";
  const r2Key = \`drawings/\${sha256}.\${safeExt}\`;
  const mimeType = MIME_MAP[extRaw] || "image/jpeg";

  // Skip upload if already exists in R2 (resumable & deduplicated!)
  let exists = false;
  try {
    await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: r2Key }));
    exists = true;
  } catch {
    exists = false;
  }

  if (!exists) {
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: r2Key,
        Body: buf,
        ContentType: mimeType,
        CacheControl: "public, max-age=31536000, immutable",
        Metadata: {
          "original-path": encodeURIComponent(originalPath),
          "original-filename": encodeURIComponent(originalFilename),
        },
      })
    );
  }

  manifest.push({
    sha256Prefix: sha256,
    r2Key,
    originalPath,
    originalFilename,
    directoryPath,
    sizeBytes: buf.byteLength,
    mimeType,
  });

  if ((i + 1) % 25 === 0 || i === files.length - 1) {
    const gb = (totalBytes / 1024 ** 3).toFixed(2);
    console.log(\`[\${i + 1}/\${files.length}] \${gb} GB processed (\${exists ? "dedup-skip" : "uploaded"})\`);
  }
}

fs.writeFileSync("archive-manifest.json", JSON.stringify({ generatedAt: Date.now(), totalBytes, items: manifest }, null, 2));
console.log("Done! Import archive-manifest.json inside the app's Ingest drawer.");
`;
}

export function generateGitHubPagesWorkflow(): string {
  return `name: Deploy Drawing Archive to GitHub Pages

on:
  push:
    branches: ["main"]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npm install
      - run: npm run build
      - uses: actions/upload-pages-artifact@v3
        with:
          path: ./dist

  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    needs: build
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
`;
}
