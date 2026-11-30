import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// ---------------------------------------------------------------------------
// Image upload (Multer, stored in backend/uploads and served from /uploads)
// ---------------------------------------------------------------------------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const uploadDir = path.resolve(__dirname, '../../uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const EXT_BY_MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp' };

export const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadDir),
    // extension comes from the verified MIME type, not from the client-supplied file name
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${EXT_BY_MIME[file.mimetype] || '.bin'}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 4 },
  fileFilter: (_req, file, cb) => {
    if (!EXT_BY_MIME[file.mimetype]) {
      const err = new Error('Only JPG, PNG, GIF, and WEBP images are supported');
      err.status = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

// If the post is rejected after multer already wrote the files, don't leave orphans behind.
export const discardUploads = (files = []) => files.forEach((f) => fs.promises.unlink(f.path).catch(() => {}));

