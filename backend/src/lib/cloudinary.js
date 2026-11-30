import { v2 as cloudinary } from 'cloudinary';
import { randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import multer from 'multer';

function configureCloudinary() {
  const keys = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'];
  const missing = keys.filter((key) => !process.env[key]?.trim());
  if (missing.length) throw new Error(`Cloudinary is not configured: set ${missing.join(', ')}`);
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
}

/** Parse multipart files in memory; every route sends the buffer through uploadToCloudinary. */
export function createUpload(maxSizeMB) {
  return multer({ storage: multer.memoryStorage(), limits: { fileSize: maxSizeMB * 1024 * 1024 } });
}

/** Upload an image, video, or document without writing a temporary file to disk. */
export async function uploadToCloudinary(file, { folder = 'files', privateFile = false } = {}) {
  if (!file?.buffer) throw new Error('A file buffer is required for upload');
  configureCloudinary();
  const resourceType = privateFile ? 'raw' : 'auto';
  const options = {
    folder: `${process.env.CLOUDINARY_FOLDER || 'pspba'}/${folder}`,
    resource_type: resourceType,
    type: privateFile ? 'authenticated' : 'upload',
    overwrite: false,
  };
  // Raw assets include their extension in the public ID, including PDFs and CVs.
  if (privateFile) options.public_id = `${randomUUID()}${extname(file.originalname || '').replace(/[^.a-zA-Z0-9]/g, '')}`;
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(new Error('Cloudinary upload failed', { cause: error }));
      if (!result?.secure_url) return reject(new Error('Cloudinary did not return a secure upload URL'));
      resolve(result);
    });
    stream.on('error', (error) => reject(new Error('Cloudinary upload failed', { cause: error })));
    stream.end(file.buffer);
  });
}

/** Return a short-lived download URL for authenticated documents, or the original public URL. */
export function cloudinaryDownloadUrl(filePath) {
  if (!/^https?:\/\//i.test(filePath || '')) return null;
  const url = new URL(filePath);
  const match = url.pathname.match(/^\/([^/]+)\/raw\/authenticated\/v\d+\/(.+)$/);
  if (url.hostname !== 'res.cloudinary.com' || !match) return filePath;
  configureCloudinary();
  if (decodeURIComponent(match[1]) !== process.env.CLOUDINARY_CLOUD_NAME) throw new Error('Cloudinary asset belongs to another cloud');
  return cloudinary.utils.private_download_url(decodeURIComponent(match[2]), '', {
    resource_type: 'raw',
    type: 'authenticated',
    expires_at: Math.floor(Date.now() / 1000) + 300,
    attachment: true,
  });
}
