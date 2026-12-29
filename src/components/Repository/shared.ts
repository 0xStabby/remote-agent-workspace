import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
export type View = 'committed' | 'staged' | 'working';
export type Scope = { project: string; view: View; rev?: string };
export type Ref = { id: string; name: string };
export type Commit = { id: string; author: string; date: string; subject: string };
export type Overview = {
  head: string;
  branch: string;
  rev: string;
  count: number;
  latest: Commit[];
  branches: Ref[];
};
export type Page = 'Code' | 'Commits' | 'Changes' | 'Review';
export type Location = {
  page: Page;
  path?: string;
  file?: boolean;
  anchor?: string;
  line?: number;
  blame?: boolean;
  commit?: Commit;
  offset?: number;
};
export type Go = (target: Location) => void;
export function useRead<T>(
  scope: Scope,
  action: string,
  params: Record<string, unknown> = {},
): { data?: T; error?: string } {
  const key = JSON.stringify({ ...scope, action, ...params });
  const [response, set] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    let active = true;
    void api<T>('repository', JSON.parse(key)).then(
      (data) => {
        if (active) set({ key, data });
      },
      (error) => {
        if (active) set({ key, error: String(error.message || error) });
      },
    );
    return () => {
      active = false;
    };
  }, [key]);
  return response?.key === key ? response : {};
}
export const bytes = (n: number) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + ' MiB'
    : n >= 1024
      ? Math.round(n / 1024) + ' KiB'
      : n + ' B';
export const short = (id: string) => id.slice(0, 8);
