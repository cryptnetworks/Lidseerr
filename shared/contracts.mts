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
export type Session = { user: User; csrf: string; setupPending?: boolean };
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
  artistMbid?: string;
  localId?: string;
  secondaryTypes?: string[];
};
export type AlbumStatus = {
  state: 'unknown' | 'missing' | 'partial' | 'imported';
  observedAt?: number;
  profile: 'unknown' | 'allowed' | 'excluded' | 'unsupported';
  tracks: {
    title: string;
    disc: number;
    number: string;
    duration?: number;
    hasFile?: boolean;
  }[];
  covered?: number;
  expected?: number;
  edition?: string;
  reason?: 'unavailable' | 'ambiguous' | 'identity' | 'unconfigured';
};
export type Shelf = { title: string; items: Music[] };
export type Discovery = {
  sources: Source[];
  source?: Source;
  shelves: Shelf[];
  limited?: boolean;
  lookupUnavailable?: boolean;
};

export type Choice = { id: string; name: string };
export type Inspection = { version: string } & (
  | { folders: Choice[]; quality: Choice[]; metadata: Choice[] }
  | { libraries: Choice[] }
);
export type Selection = {
  root: string;
  quality: string;
  metadata: string;
  library: string;
};
export type SetupService = {
  name: Source;
  configured: boolean;
  active: boolean;
  verified?: {
    version: string;
    checked: number;
    selection: Selection;
    summary: string;
  };
};
export type SetupStatus = {
  revision: number;
  complete: boolean;
  services: SetupService[];
};
