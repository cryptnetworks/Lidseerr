import { useState } from 'react';
import type { Music } from '../shared/contracts.mts';
export function Cover({
  item,
}: {
  item: Pick<Music, 'kind' | 'id' | 'title' | 'mbid' | 'art' | 'fallbackArt'>;
}) {
  const [failed, fail] = useState<string[]>([]);
  const src = [item.art, item.fallbackArt].find(
    (value) => value && !failed.includes(value),
  );
  // Keep the same fallback across visits without sending artwork requests
  // to an external provider. Real server-supplied covers take precedence.
  let tone = 0;
  for (const c of item.title + (item.mbid ?? item.id))
    tone = (tone * 31 + c.charCodeAt(0)) % 997;
  tone %= 8;
  const initials = item.title
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();
  return (
    <span className={'cover ' + item.kind + ' tone-' + tone} aria-hidden="true">
      {item.kind === 'artist' ? (
        <span className="artist-initials">{initials}</span>
      ) : (
        <span className="vinyl" />
      )}
      {src && (
        <img
          loading="lazy"
          alt=""
          src={src}
          onError={() => fail((prior) => prior.concat(src))}
        />
      )}
    </span>
  );
}
