/** What the server takes for a page, in the same words (`server/src/media`). */
export const MAX_UPLOAD = 5 * 1024 * 1024
export const MAX_IMAGE_LABEL = '5 MB'
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']

/** Why this can't be sent, or null. The server refuses large files in a way that looks like a lost connection. */
export function imageProblem({ size, type }: Pick<File, 'size' | 'type'>): string | null {
  // Some systems don't know newer types. The server looks at the content.
  if (type && !IMAGE_TYPES.includes(type)) return 'Use a PNG, JPG, WebP, GIF or AVIF image.'
  return size > MAX_UPLOAD ? `Images can be up to ${MAX_IMAGE_LABEL}.` : null
}
