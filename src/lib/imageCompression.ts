import imageCompression from 'browser-image-compression';
import { upload } from '@vercel/blob/client';

async function compressImageViaCanvas(file: File, maxDim = 1600, quality = 0.82): Promise<File> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return file;
  const bitmap = await createImageBitmap(file);
  try {
    let { width, height } = bitmap;
    if (width > maxDim || height > maxDim) {
      if (width >= height) {
        height = Math.round((height * maxDim) / width);
        width = maxDim;
      } else {
        width = Math.round((width * maxDim) / height);
        height = maxDim;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, width, height);

    const outType = file.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, outType, quality));
    if (!blob) return file;
    if (blob.size >= file.size && width === bitmap.width && height === bitmap.height) {
      return file;
    }
    const ext = outType === 'image/webp' ? '.webp' : '.jpg';
    const baseName = (file.name || 'image').replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}${ext}`, { type: outType, lastModified: Date.now() });
  } finally {
    bitmap.close();
  }
}

export async function compressImageIfNeeded(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) {
    return file;
  }
  try {
    return await compressImageViaCanvas(file, 1600, 0.82);
  } catch {
    try {
      return await imageCompression(file, {
        maxSizeMB: 0.45,
        maxWidthOrHeight: 1600,
        initialQuality: 0.82,
        useWebWorker: true,
      });
    } catch (err) {
      console.warn('Image compression failed, using original file:', err);
      return file;
    }
  }
}

export async function fileToCompressedDataUrl(file: File): Promise<string> {
  const processed = await compressImageIfNeeded(file);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(processed);
  });
}

export async function uploadFileCompressed(
  file: File,
  folder: string,
  authHeaders: Record<string, string>
): Promise<string> {
  const processed = await compressImageIfNeeded(file);
  const safeName = (processed.name || file.name || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_');

  // Direct client-to-Blob upload (bypasses Vercel serverless body limit & reduces invocations)
  try {
    const blob = await upload(`${folder}/${Date.now()}_${safeName}`, processed, {
      access: 'public',
      handleUploadUrl: '/api/files/blob-token',
      headers: authHeaders,
    });
    if (blob?.url) return blob.url;
  } catch {
    // Fallback to server upload route (e.g. local dev without BLOB_READ_WRITE_TOKEN)
  }

  const formData = new FormData();
  formData.append('file', processed, processed.name || file.name || 'upload');
  formData.append('folder', folder);

  const res = await fetch('/api/files/upload', {
    method: 'POST',
    headers: authHeaders,
    body: formData,
  });

  if (res.ok) {
    const data = await res.json();
    if (data.url) return data.url;
  }

  return fileToCompressedDataUrl(processed);
}
