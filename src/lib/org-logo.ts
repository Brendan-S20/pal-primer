// A business's logo file: where it goes and what it may be. The bucket comes
// from its own migration, which may not have run; until it has, the Branding
// page takes a web address only. Either way the address is kept in
// organizations.logo_url, the column the portal, signup form, emails and
// directory already read.

export const ORG_LOGO_BUCKET = "org-logos";
/** What the picker takes. SVG is left out: it can carry script. */
export const ORG_LOGO_ACCEPT = "image/png,image/jpeg,image/webp";
/** The longest side that is stored, in pixels. */
export const ORG_LOGO_MAX_SIDE = 800;
const ORG_LOGO_MAX_SOURCE_BYTES = 10 * 1024 * 1024;

/** Why a chosen file cannot be used, in words for the owner, or null. */
export function logoFileProblem(file: { type: string; size: number }): string | null {
  if (!ORG_LOGO_ACCEPT.split(",").includes(file.type)) return "Choose a PNG, JPG or WebP image.";
  if (file.size > ORG_LOGO_MAX_SOURCE_BYTES)
    return "That image is over 10 MB. Choose a smaller one.";
  return null;
}

/** The storage rules read the first folder as the business. A new name every
 *  time, so an email already sent keeps the logo it was sent with. */
export function orgLogoPath(orgId: string, fileId: string): string {
  return `${orgId}/${fileId}.png`;
}

/** Redraw to a PNG no larger than ORG_LOGO_MAX_SIDE: keeps transparency and
 *  carries pixels only, never the file's EXIF or GPS. Browser only. */
export async function reencodeLogo(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("That file did not open as an image.");
  const scale = Math.min(1, ORG_LOGO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) throw new Error("That image could not be prepared. Try another one.");
  return blob;
}
