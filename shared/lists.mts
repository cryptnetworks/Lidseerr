// These projections are also the disclosure boundary between staff and reporters.
export const categories = {
  edition: 'Wrong edition',
  tracks: 'Missing tracks',
  tags: 'Incorrect tags',
  quality: 'Audio quality',
  playback: 'Playback',
} as const;
export type Category = keyof typeof categories;
export const blockKinds = {
  artist: 'Artist',
  group: 'Album',
  tag: 'Tag',
} as const;
export type ListState = { saved?: number; tags: string[] };
export type Saved = {
  id: number;
  kind: 'album' | 'artist';
  restricted: boolean;
  name: string;
  title: string;
  created: number;
};
export type Watchlist = {
  saved: Saved[];
  notices: { id: number; title: string; name: string; released: number }[];
};
export type Block = {
  id: number;
  kind: keyof typeof blockKinds;
  label: string;
  reason: string;
  created: number;
  expires: number | null;
};
export type Issue = {
  id: number;
  title: string;
  name: string;
  category: Category;
  resolved: boolean;
  updated: number;
};
export type Issues = {
  items: Issue[];
  open: number;
  resolved: number;
  pages: number;
};
export type Thread = Issue & {
  mine: boolean;
  message: string;
  revision: number;
  comments: {
    id: number;
    mine: boolean;
    staff: boolean;
    private: boolean;
    message: string;
    created: number;
    revision: number;
  }[];
  staff?: {
    revision: number;
    linked: string | null;
    holds: { key: string; checked: number; requestId?: number }[];
  };
};
