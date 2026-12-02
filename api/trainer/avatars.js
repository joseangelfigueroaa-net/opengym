/* Profile photos and gym logos (Trainnery).
 *
 *   avatars/<userId>     a person's profile photo (trainer, client or owner)
 *   gymlogos/<gymId>     a gym's logo
 *
 * The record keeps only { v, type }: v changes with every upload, so the app can ask for
 * /api/avatar?id=…&v=… and cache it for good. The app shrinks and re-encodes the image before it
 * is sent (which also drops the photo's location and camera data); the server still checks the
 * type by its first bytes and caps the size. Served only to signed-in people.
 */
import { looksLike } from './content.js';

export const MAX_IMAGE = 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export class ImageError extends Error {}

/** Validates an uploaded image; returns { type, bytes }. */
export function cleanImage(file) {
  if (!file || !file.data) throw new ImageError('choose an image');
  const type = String(file.type || '');
  if (!IMAGE_TYPES.includes(type)) throw new ImageError('images must be JPG, PNG or WebP');
  const bytes = Buffer.from(String(file.data), 'base64');
  if (!bytes.length) throw new ImageError('the image is empty');
  if (bytes.length > MAX_IMAGE) throw new ImageError('images are limited to 1 MB');
  if (!looksLike(type, bytes)) throw new ImageError('the file does not match its type');
  return { type, bytes };
}

/** The version the app uses to ask for the image, or null when there is none. */
export const versionOf = holder => (holder && holder.avatar ? holder.avatar.v : null);
export const logoOf = gym => (gym && gym.logo ? gym.logo.v : null);
