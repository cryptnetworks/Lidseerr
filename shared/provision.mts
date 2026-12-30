import type { Player } from './library-sync.mts';

export const maxImport = 20;
export const maxDirectory = 2000;
export type ImportStatus = { source?: Player; revision?: string };
export type ImportRow = {
  index: number;
  name: string;
  username: string;
  state: 'ready' | 'taken' | 'pending' | 'imported';
};
export type DirectoryPreview = {
  receipt: string;
  rows: ImportRow[];
  exported: boolean;
};
export type IssuedClaim = {
  id: number;
  name: string;
  username: string;
  code: string;
  expires: number;
};

// Parse only Navidrome's "user list --format json" selection. Email,
// library paths, admin privileges and activity never enter the request.
export function navidromeRoster(input: string) {
  const data: unknown = JSON.parse(input);
  if (!Array.isArray(data) || !data.length || data.length > maxDirectory)
    throw Error('Invalid directory');
  return data.map((item) => {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(item.id) ||
      typeof item.username !== 'string' ||
      !item.username.trim() ||
      item.username.length > 100
    )
      throw Error('Invalid account');
    return { id: item.id as string, username: item.username as string };
  });
}
