import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { uploadToCloudinary } from '../src/lib/cloudinary.js';

const backendDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const uploadsDir = join(backendDir, 'uploads');
const manifestPath = join(backendDir, 'cloudinary-upload-manifest.json');
dotenv.config({ path: join(backendDir, '..', '.env'), quiet: true });
dotenv.config({ path: join(backendDir, '.env'), quiet: true });

async function listFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(fullPath));
    else if (entry.isFile() && entry.name !== '.DS_Store') files.push(fullPath);
  }
  return files.sort();
}

let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  manifest = { source: 'backend/uploads', files: {} };
}

const files = await listFiles(uploadsDir);
for (const fullPath of files) {
  const localPath = relative(uploadsDir, fullPath).split('\\').join('/');
  const buffer = await readFile(fullPath);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  if (manifest.files[localPath]?.sha256 === sha256) {
    console.log(`Already uploaded: ${localPath}`);
    continue;
  }
  const uploaded = await uploadToCloudinary({ buffer, originalname: localPath }, { folder: 'legacy-uploads' });
  manifest.files[localPath] = {
    url: uploaded.secure_url,
    publicId: uploaded.public_id,
    resourceType: uploaded.resource_type,
    bytes: buffer.length,
    sha256,
  };
  // Save each result so an interrupted migration resumes without duplicating uploads.
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`Uploaded: ${localPath}`);
}
console.log(`Complete: ${files.length} files mapped in backend/cloudinary-upload-manifest.json`);
