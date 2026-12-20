import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';

export interface ProcessedMedia {
  media_type: 'image' | 'video';
  url: string;
  thumbnail_url: string | null;
  medium_url: string | null;
  file_path: string | null;
  file_name: string;
  file_size: number;
  mime_type: string;
  width: number | null;
  height: number | null;
  aspect_ratio: number | null;
}

const ensuredUploadDirs = new Set<string>();

export function getUploadsDir(): string {
  const baseDir = process.env.UPLOADS_PATH || path.resolve(process.cwd(), 'data/uploads');
  if (!ensuredUploadDirs.has(baseDir) || !fs.existsSync(baseDir)) {
    const dirs = [
      baseDir,
      path.join(baseDir, 'originals'),
      path.join(baseDir, 'thumbnails'),
      path.join(baseDir, 'medium'),
      path.join(baseDir, 'videos'),
      path.join(baseDir, 'temp'),
    ];

    for (const dir of dirs) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
    ensuredUploadDirs.add(baseDir);
  }

  return baseDir;
}

function resolveManagedUploadPath(uploadsDir: string, candidate?: string | null): string | null {
  if (!candidate) return null;
  const resolvedBase = path.resolve(uploadsDir);
  let targetPath: string;
  if (candidate.startsWith('/uploads/')) {
    targetPath = path.resolve(resolvedBase, candidate.slice('/uploads/'.length));
  } else if (path.isAbsolute(candidate)) {
    targetPath = path.resolve(candidate);
  } else {
    return null;
  }

  if (targetPath === resolvedBase || !targetPath.startsWith(`${resolvedBase}${path.sep}`)) {
    return null;
  }
  return targetPath;
}

export async function deleteLocalMediaFiles(media: {
  url?: string | null;
  thumbnail_url?: string | null;
  medium_url?: string | null;
  file_path?: string | null;
}): Promise<void> {
  const uploadsDir = getUploadsDir();
  const candidates = new Set<string>();
  for (const ref of [media.url, media.thumbnail_url, media.medium_url, media.file_path]) {
    const resolved = resolveManagedUploadPath(uploadsDir, ref);
    if (resolved) candidates.add(resolved);
  }

  await Promise.all(
    Array.from(candidates).map((filePath) => fs.promises.unlink(filePath).catch(() => {}))
  );
}

export async function processUploadedFile(file: Express.Multer.File): Promise<ProcessedMedia> {
  const uploadsDir = getUploadsDir();
  const fileHash = crypto.randomBytes(12).toString('hex');
  const sanitizedOriginalName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
  const isVideo = file.mimetype.startsWith('video/');
  const isImage = file.mimetype.startsWith('image/');
  const hasDiskPath = !!file.path && fs.existsSync(file.path);
  const fileSize = file.size || 0;

  if (isVideo) {
    const videoFileName = `${fileHash}_${sanitizedOriginalName}`;
    const targetPath = path.join(uploadsDir, 'videos', videoFileName);

    if (hasDiskPath) {
      // Move streamed disk file to destination
      await fs.promises.rename(file.path, targetPath).catch(async () => {
        await fs.promises.copyFile(file.path, targetPath);
        await fs.promises.unlink(file.path).catch(() => {});
      });
    } else if (file.buffer) {
      await fs.promises.writeFile(targetPath, file.buffer);
    }

    return {
      media_type: 'video',
      url: `/uploads/videos/${videoFileName}`,
      thumbnail_url: null,
      medium_url: null,
      file_path: targetPath,
      file_name: file.originalname,
      file_size: fileSize,
      mime_type: file.mimetype,
      width: null,
      height: null,
      aspect_ratio: null,
    };
  }

  if (isImage) {
    // Check if SVG
    if (file.mimetype === 'image/svg+xml') {
      const svgFileName = `${fileHash}_${sanitizedOriginalName}`;
      const targetPath = path.join(uploadsDir, 'originals', svgFileName);

      if (hasDiskPath) {
        await fs.promises.rename(file.path, targetPath).catch(async () => {
          await fs.promises.copyFile(file.path, targetPath);
          await fs.promises.unlink(file.path).catch(() => {});
        });
      } else if (file.buffer) {
        await fs.promises.writeFile(targetPath, file.buffer);
      }

      return {
        media_type: 'image',
        url: `/uploads/originals/${svgFileName}`,
        thumbnail_url: `/uploads/originals/${svgFileName}`,
        medium_url: `/uploads/originals/${svgFileName}`,
        file_path: targetPath,
        file_name: file.originalname,
        file_size: fileSize,
        mime_type: file.mimetype,
        width: null,
        height: null,
        aspect_ratio: null,
      };
    }

    // Process raster image with sharp using file path (or buffer fallback)
    try {
      const imageInput = hasDiskPath ? file.path : file.buffer;
      const imageInstance = sharp(imageInput);
      const metadata = await imageInstance.metadata();
      const width = metadata.width || null;
      const height = metadata.height || null;
      const aspect_ratio = width && height ? Number((width / height).toFixed(4)) : null;

      // Save original file and generate WebP variants concurrently from a single sharp pipeline
      const ext = path.extname(file.originalname) || `.${metadata.format || 'jpg'}`;
      const originalFileName = `${fileHash}_original${ext}`;
      const originalPath = path.join(uploadsDir, 'originals', originalFileName);
      const mediumFileName = `${fileHash}_medium.webp`;
      const mediumPath = path.join(uploadsDir, 'medium', mediumFileName);
      const thumbFileName = `${fileHash}_thumb.webp`;
      const thumbPath = path.join(uploadsDir, 'thumbnails', thumbFileName);

      const saveOriginal = hasDiskPath
        ? fs.promises.copyFile(file.path, originalPath)
        : file.buffer
          ? fs.promises.writeFile(originalPath, file.buffer)
          : Promise.resolve();

      await Promise.all([
        saveOriginal,
        imageInstance
          .clone()
          .resize({ width: 640, withoutEnlargement: true })
          .webp({ quality: 85 })
          .toFile(mediumPath),
        imageInstance
          .clone()
          .resize({ width: 320, withoutEnlargement: true })
          .webp({ quality: 80 })
          .toFile(thumbPath),
      ]);

      return {
        media_type: 'image',
        url: `/uploads/originals/${originalFileName}`,
        thumbnail_url: `/uploads/thumbnails/${thumbFileName}`,
        medium_url: `/uploads/medium/${mediumFileName}`,
        file_path: originalPath,
        file_name: file.originalname,
        file_size: fileSize,
        mime_type: file.mimetype,
        width,
        height,
        aspect_ratio,
      };
    } finally {
      // Guaranteed cleanup of temp file even if sharp/fs throws an error
      if (hasDiskPath) {
        await fs.promises.unlink(file.path).catch(() => {});
      }
    }
  }

  // Cleanup temp file on unsupported type
  if (hasDiskPath) {
    await fs.promises.unlink(file.path).catch(() => {});
  }

  throw new Error(`Unsupported media MIME type: ${file.mimetype}`);
}
