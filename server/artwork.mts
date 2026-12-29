import type { Read } from './service.mts';

// These images are intentionally public. Only the operator can select upstream IDs.
export function artworkSources(setting: string) {
  if (!setting) return [];
  const selections = [...new Set(setting.split(',').map((x) => x.trim()))];
  if (selections.length > 8)
    throw Error('Choose up to eight public backdrops.');
  return selections.map((value) => {
    const match = /^(artist|album):([1-9]\d{0,8})$/.exec(value);
    if (!match)
      throw Error('Expected artist:ID or album:ID in PUBLIC_BACKDROPS');
    return (
      'mediacover/' +
      match[1] +
      '/' +
      match[2] +
      '/' +
      (match[1] === 'album' ? 'cover' : 'fanart') +
      '.jpg'
    );
  });
}
export async function loadArt(read: Read, sources: string[]) {
  const images: Buffer[] = [];
  for (const path of sources) {
    try {
      const data = await read(path);
      if (
        Buffer.isBuffer(data) &&
        data.length <= 2_000_000 &&
        data[0] === 255 &&
        data[1] === 216 &&
        data[2] === 255
      )
        images.push(data);
    } catch {
      // A missing or unavailable cover must never prevent sign-in.
    }
  }
  return images;
}
