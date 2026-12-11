export const MAX_IMAGE_UPLOAD_BYTES = 5 * 1024 * 1024;

/**
 * Re-encodes JPEG, PNG, and WebP files via an offscreen canvas to strip EXIF/GPS metadata.
 * Non-image files (such as PDFs) or environments without `createImageBitmap` are returned unchanged.
 */
export async function stripImageExif(
  file: File,
  maxBytes: number = MAX_IMAGE_UPLOAD_BYTES,
): Promise<File> {
  if (!file.type.startsWith("image/") || typeof createImageBitmap !== "function") {
    return file;
  }
  let bitmap: ImageBitmap | null = null;
  const canvas = document.createElement("canvas");
  try {
    bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1920 / Math.max(1, bitmap.width));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const targetType =
      file.type === "image/png"
        ? "image/png"
        : file.type === "image/webp"
          ? "image/webp"
          : "image/jpeg";
    for (const quality of [0.85, 0.72, 0.58]) {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, targetType, quality),
      );
      if (!blob) break;
      if (blob.size <= maxBytes) {
        const baseName = file.name.replace(/\.[^.]+$/, "") || "evidence";
        const ext = targetType === "image/png" ? "png" : targetType === "image/webp" ? "webp" : "jpg";
        return new File([blob], `${baseName}.${ext}`, { type: targetType });
      }
    }
    return file;
  } catch {
    // Synthetic or unsupported bitmaps fall back to original file after size/MIME check.
    return file;
  } finally {
    bitmap?.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}
