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

function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function fanartIds(catalog: unknown) {
  if (!Array.isArray(catalog)) throw Error('Invalid artist catalog');
  const ids = new Set<number>();
  for (const artist of catalog) {
    if (
      Number.isInteger(artist?.id) &&
      artist.id > 0 &&
      artist.id <= 999999999 &&
      Array.isArray(artist.images) &&
      artist.images.some(
        (image: unknown) =>
          typeof image === 'object' &&
          image !== null &&
          'coverType' in image &&
          image.coverType === 'fanart',
      )
    )
      ids.add(artist.id);
  }
  return [...ids];
}

// One shuffle per server. Neither artist IDs nor upstream image URLs reach the client.
export function randomArtwork(read: Read, now = Date.now) {
  let catalog: number[] = [],
    remaining: number[] = [];
  let nextCatalog = 0,
    nextBatch = 0;
  let current = new Map<string, Buffer>(),
    previous = new Map<string, Buffer>();
  let pending: Promise<void> | undefined;
  async function refresh() {
    if (now() >= nextCatalog) {
      try {
        const ids = fanartIds(await read('artist'));
        const eligible = new Set(ids);
        const known = new Set(catalog);
        remaining = shuffle([
          ...remaining.filter((id) => eligible.has(id)),
          ...ids.filter((id) => !known.has(id)),
        ]);
        catalog = ids;
        nextCatalog = now() + 3600000;
        if (!ids.length) {
          current.clear();
          previous.clear();
        }
      } catch {
        nextCatalog = now() + 300000;
      }
    }
    if (!remaining.length) remaining = shuffle([...catalog]);
    const batch = new Map<string, Buffer>();
    for (
      let attempts = 0;
      remaining.length && attempts < 12 && batch.size < 8;
      attempts++
    ) {
      const [image] = await loadArt(
        read,
        artworkSources('artist:' + remaining.pop()),
      );
      if (image && ![...batch.values()].some((other) => other.equals(image)))
        batch.set('random-' + crypto.randomUUID(), image);
    }
    if (batch.size) {
      previous = current;
      current = batch;
    }
  }
  return {
    async list() {
      if (!pending && now() >= nextBatch) {
        pending = refresh().finally(() => {
          nextBatch = now() + 42000;
          pending = undefined;
        });
      }
      await pending;
      return shuffle([...current.keys()]).map((key) => '/backdrops/' + key);
    },
    image(key: string) {
      return current.get(key) ?? previous.get(key);
    },
  };
}
