import type {
  RequestItem,
  RequestList,
  RequestPolicy,
  RequestState,
} from './contracts.mts';

export type RequestView = 'mine' | 'review' | 'delivery' | 'history';
export type RequestKind = 'Album' | 'EP';
export type WindowRule = {
  type: RequestKind;
  days: number;
  limit: number | null;
};
export type Budget = WindowRule & { remaining: number | null; reset?: number };
export type AutoMode = 'off' | 'both' | RequestKind;
export type ExtendedPolicy = RequestPolicy & {
  revision: string;
  rules: WindowRule[];
  modes: Record<string, AutoMode>;
};
export type RequestDetails = RequestState & {
  budgets: Budget[];
  reset?: number;
  blocked?: string;
};
// Respect both rolling windows across an ordered selection. This is a
// preview only. Each actual submission obtains a fresh database check.
export function selectionBudget() {
  const used = new Map<string, number>();
  let total = 0;
  return (state: RequestDetails, kind: string) => {
    if (state.blocked || state.active) return state.blocked;
    const type = kind.toLowerCase();
    const remaining = state.budgets.find(
      (b) => b.type.toLowerCase() === type,
    )?.remaining;
    const count = used.get(type) ?? 0;
    if (state.quota.remaining !== null && state.quota.remaining <= total)
      return 'Earlier selections use your remaining weekly allowance';
    if (remaining != null && remaining <= count)
      return 'Earlier selections use your remaining ' + kind + ' allowance';
    used.set(type, count + 1);
    total++;
  };
}
export type Entry = RequestItem & {
  artistMbid?: string;
  art?: string;
  transfers?: {
    sender: string;
    recipient: string;
    actor: string;
    transferred: number;
  }[];
  requesterId?: number;
  preflight?: string;
  edit?: { version: number; delay: number; presetId: number | null };
  percent?: number;
  eta?: number;
  scheduled?: number;
  release?: string;
  requireEdition?: boolean;
  preset?: string;
  local?: boolean;
  canRetry?: boolean;
  onBehalfBy?: string;
  blocked?: string;
};
export type RequestPage = Omit<RequestList, 'items'> & {
  items: Entry[];
  budgets: Budget[];
  reset?: number;
  total: number;
  page: number;
  pages: number;
};
export type RecentRequests = {
  recent: Pick<
    Entry,
    'id' | 'title' | 'artist' | 'decision' | 'processing' | 'group' | 'art'
  >[];
  pending?: number;
  delivery?: number;
};
export const requestDelays = {
  '0': 'When approved',
  '1': '1 hour after approval',
  '24': '1 day after approval',
  '72': '3 days after approval',
} as const;
export type DeliveryPreset = {
  id: number;
  name: string;
  root: number;
  quality: number;
  metadata: number;
  tag: number;
};
export type PresetRule = DeliveryPreset & { applies: AutoMode };
export const ruleOrder = (rules: PresetRule[]) =>
  rules.map((r) => r.id + ':' + r.applies).join(',');
export function suggestedPreset(rules: PresetRule[], kind: string) {
  return rules.find(
    (rule) =>
      rule.applies === 'both' ||
      (rule.applies !== 'off' &&
        rule.applies.toLowerCase() === kind.toLowerCase()),
  );
}
export type PresetChoices = {
  revision: string;
  folders: { id: string; name: string }[];
  quality: { id: string; name: string }[];
  metadata: { id: string; name: string }[];
  tags: number[];
};
