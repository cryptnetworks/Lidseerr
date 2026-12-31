export type Card = {
  requestId?: number;
  stale?: boolean;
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
export type User = import('./access.mts').Overrides & {
  username: string;
  role: Role;
  id: number;
};
export type Session = {
  profile?: import('./profile.mts').Profile;
  title?: string;
  user: User;
  csrf: string;
  setupPending?: boolean;
};
export type Holds = {
  configured: boolean;
  cards: Card[];
  lidarr?: string;
  errors?: number;
};

export type Source = 'Lidarr' | 'Plex' | 'Jellyfin' | 'Navidrome';
export type Music = {
  /** Route selections by their origin, even in a merged shelf. */
  source?: Source;
  /** Shared catalog listing only. Opening an album verifies edition and track evidence. */
  library?: Exclude<Source, 'Lidarr'>;
  id: string;
  kind: 'artist' | 'album';
  title: string;
  artist?: string;
  artistId?: string;
  detail?: string;
  year?: number;
  type?: string;
  art?: string;
  fallbackArt?: string;
  genres?: string[];
  mbid?: string;
  artistMbid?: string;
  localId?: string;
  /** Playback copy or the sole monitored Lidarr edition, distinct from a release group. */
  releaseMbid?: string;
  aliases?: string[];
  bio?: string;
  labels?: string[];
  language?: string;
  country?: string;
  credits?: string[];
  duration?: number;
  series?: string[];
  editions?: { name: string; monitored: boolean }[];
  rating?: number;
  votes?: number;
  activity?: number;
  availability?:
    'Imported' | 'Files' | 'Partial' | 'Missing' | 'Pending' | 'Approved';
  releaseDate?: string;
  secondaryTypes?: string[];
};
export type AlbumStatus = {
  releaseMbid?: string;
  playback?: import('./library-sync.mts').Playback[];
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
  unavailable?: Source[];
  more?: boolean;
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
  connection?: {
    url: string;
    managed: boolean;
    allowHttp: boolean;
    publicHost?: string;
    locked: boolean;
  };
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
  platform?: import('./platform.mts').PlatformStatus;
  revision: number;
  complete: boolean;
  services: SetupService[];
};

export type Quota = {
  limit: number | null;
  remaining: number | null;
  automatic: boolean;
};
export type Inbox = {
  unread: number;
  items: {
    id: number;
    title: string;
    artist: string;
    event: 'approved' | 'declined' | 'hold' | 'finished' | 'recovered';
    time: number;
    read: boolean;
  }[];
};
export type NotificationSettings = {
  configured: boolean;
  enabled: boolean;
  grace: number;
  queued: number;
  failed: number;
  uncertain: number;
};
export type Progress = {
  library: AlbumStatus['state'];
  state:
    | 'checking'
    | 'searching'
    | 'downloading'
    | 'processing'
    | 'waiting'
    | 'review'
    | 'hold'
    | 'finished';
  message: string;
  checked?: number;
  attempted: number;
  stale: boolean;
  covered?: number;
  expected?: number;
};
export type RequestItem = {
  progress?: Progress;
  id: number;
  title: string;
  artist: string;
  group: string;
  type: string;
  created: number;
  observedAt: number;
  decision: 'pending' | 'approved' | 'declined' | 'withdrawn';
  processing: 'queued' | 'submitted' | 'waiting' | 'review' | 'finished' | null;
  relation: 'owner' | 'following' | 'other';
  requester?: string;
  canWithdraw: boolean;
  history: { time: number; action: string; reason: string }[];
};
export type RequestState = {
  allowPartial?: boolean;
  allowEP?: boolean;
  active?: {
    id: number;
    relation: RequestItem['relation'];
    decision: 'pending' | 'approved';
  };
  quota: Quota;
  configured: boolean;
  enabled: boolean;
};
export type RequestList = {
  items: RequestItem[];
  quota: Quota;
  enabled: boolean;
};
export type RequestPolicy = {
  limit: number | null;
  members: { id: number; username: string; automatic: boolean }[];
};

export type HealthStatus = {
  revision: number;
  ready: boolean;
  writes: boolean;
  jobs: { queued: number; leased: number; failed: number; review: number };
  deliveries: { pending: number; failed: number; uncertain: number };
  progress: { checked: number | null; failed: number };
  services: {
    name: Source;
    configured: boolean;
    active: boolean;
    version?: string;
    checked?: number;
    healthy?: boolean;
    catalog?: number;
    slot?: 'A' | 'B';
    alternate?: boolean;
  }[];
};

export type Preferences = {
  revision: number;
  title: string;
  defaultSource: Source | '';
  hideRequested: boolean;
  hideAvailable: boolean;
  cacheImages: boolean;
  allowPartial: boolean;
  allowEP: boolean;
  dnsCacheEnabled: boolean;
  dnsCacheForceMinTtl: number;
  dnsCacheForceMaxTtl: number;
  timeout: number;
  pollMinutes: number;
  libraryHours: number;
};
export type SystemSettings = {
  preferences: Preferences;
  origin: string;
  sources: Source[];
  images: number;
  feeds: number;
  writer: boolean;
  version: string;
  schema: number;
};
