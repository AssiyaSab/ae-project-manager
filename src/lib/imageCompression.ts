import imageCompression from 'browser-image-compression';
import { upload } from '@vercel/blob/client';

export async function compressImageIfNeeded(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) {
    return file;
  }
  try {
    const compressed = await imageCompression(file, {
      maxSizeMB: 0.3,
      maxWidthOrHeight: 1600,
      initialQuality: 0.75,
      useWebWorker: true,
    });
    return compressed;
  } catch (err) {
    console.warn('Image compression failed, using original file:', err);
    return file;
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
