export type Card = {
  key: string;
  title: string;
  artist: string;
  finding: string;
  guidance: string;
  checked: number;
  edition?: string;
  monitored?: string;
  mapped?: number;
  expected?: number;
  covered?: number;
};

export type Role = 'admin' | 'moderator' | 'listener';
export type User = { username: string; role: Role; id: number };
export type Session = { user: User; csrf: string };
export type Holds = {
  configured: boolean;
  cards: Card[];
  lidarr?: string;
  errors?: number;
};

export type Source = 'Lidarr' | 'Plex' | 'Jellyfin' | 'Navidrome';
export type Music = {
  id: string;
  kind: 'artist' | 'album';
  title: string;
  artist?: string;
  artistId?: string;
  detail?: string;
  year?: number;
  type?: string;
  art?: string;
  genres?: string[];
  mbid?: string;
};
export type Shelf = { title: string; items: Music[] };
export type Discovery = {
  sources: Source[];
  source?: Source;
  shelves: Shelf[];
  limited?: boolean;
};
