import type { Session } from '../shared/contracts.mts';

export async function request<T>(
  route: string,
  session?: Session,
  data?: Record<string, string>,
  { poll = false }: { poll?: boolean } = {},
): Promise<T> {
  const response = await fetch('/api/v1/' + route, {
    method: data ? 'POST' : 'GET',
    headers: data
      ? {
          'Content-Type': 'application/json',
          'X-CSRF-Token': session?.csrf ?? '',
        }
      : poll
        ? { 'X-Lidseerr-Poll': '1' }
        : {},
    body: data ? JSON.stringify(data) : undefined,
  });
  if (response.status === 401 && session && route !== 'password')
    location.reload();
  const result = await response.json().catch(() => null);
  if (!response.ok)
    throw Error(result?.error || 'Request failed. Please try again.');
  return result;
}
