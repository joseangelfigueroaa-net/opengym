// Images people upload as their profile photo or their gym's logo, prepared on the phone.
//
// Redrawing the picture on a canvas does three jobs at once: it shrinks a 4 MB camera photo to a
// few dozen KB, it turns HEIC or whatever the camera produced into JPG/PNG/WebP, and it drops the
// EXIF data — including the place where the photo was taken — before anything leaves the phone.

const MAX_INPUT = 25 * 1024 * 1024

async function decode(file) {
  if (!file || !/^image\//.test(file.type || 'image/')) throw new Error('not_image')
  if (file.size > MAX_INPUT) throw new Error('too_big')
  return createImageBitmap(file, { imageOrientation: 'from-image' })
}

const toBlob = (canvas, type, quality) => new Promise(r => canvas.toBlob(r, type, quality))

// WebP where the browser can encode it; Safari falls back to JPG (or PNG when transparency matters).
async function encode(canvas, transparent) {
  const webp = await toBlob(canvas, 'image/webp', 0.86)
  if (webp && webp.type === 'image/webp') return webp
  return transparent ? toBlob(canvas, 'image/png') : toBlob(canvas, 'image/jpeg', 0.86)
}

const toBase64 = blob => new Promise((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result).split(',')[1])
  r.onerror = reject
  r.readAsDataURL(blob)
})

/** A profile photo: the centre square of the picture, `size` px a side. */
export async function squarePhoto(file, size = 512) {
  const img = await decode(file)
  const side = Math.min(img.width, img.height)
  const c = document.createElement('canvas'); c.width = c.height = Math.min(size, side)
  c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, c.width, c.height)
  img.close?.()
  const blob = await encode(c, false)
  return { type: blob.type, data: await toBase64(blob) }
}

/** A logo: the whole picture, fitted inside `max` px, keeping transparency. */
export async function fittedLogo(file, max = 512) {
  const img = await decode(file)
  const k = Math.min(1, max / Math.max(img.width, img.height))
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k)
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  img.close?.()
  const blob = await encode(c, true)
  return { type: blob.type, data: await toBase64(blob) }
}
