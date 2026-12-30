export const languages = { en: 'English', es: 'Español', ar: 'العربية' };
export const avatars = {
  violet: 'Violet',
  blue: 'Ocean',
  rose: 'Cherry',
  teal: 'Forest',
  amber: 'Amber',
};
export type Profile = {
  display: string;
  avatar: keyof typeof avatars;
  language: keyof typeof languages;
  zone: string;
  revision: number;
};
export type Overview = {
  profile: Profile;
  requested: number;
  available: number;
  saved: number;
  following: number;
  open: number;
};
export const rows = {
  recent: 'Recent requests',
  saved: 'Watchlist',
  searches: 'Saved searches',
  popular: 'Popular here',
  recommended: 'Recommended for you',
  new: 'New releases',
  artists: 'Recently added',
  upcoming: 'Coming soon',
  collections: 'Browse collections',
  more: 'More artists',
};
export type Row = keyof typeof rows;
export type Layout = {
  order: Row[];
  hidden: Row[];
  searches: string[];
  revision: number;
};
