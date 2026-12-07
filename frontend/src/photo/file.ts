/** Client-side check of the chosen photo (the backend checks again, by content). */

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PHOTO_ACCEPT = PHOTO_TYPES.join(',');
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;

export type PhotoFileProblem = 'type' | 'size' | 'empty';

export function checkPhotoFile(file: Pick<File, 'type' | 'size'>): PhotoFileProblem | null {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size === 0) return 'empty';
  if (file.size > PHOTO_MAX_BYTES) return 'size';
  return null;
}

/** "3,4 МБ" / "820 КБ" (decimal comma like the rest of the UI). */
export function fileSizeParts(bytes: number): { value: number; digits: number; unit: 'kb' | 'mb' } {
  if (bytes >= 1024 * 1024) return { value: bytes / (1024 * 1024), digits: 1, unit: 'mb' };
  return { value: Math.max(1, Math.round(bytes / 1024)), digits: 0, unit: 'kb' };
}
