export type ExploreView = 'map' | 'wall' | 'atlas' | 'timeline';
export type ExploreSettings = {
  host: string;
  scope: string;
  wallKeys: string[];
  defaultView: ExploreView;
};
export type Reading = {
  archived?: boolean;
  seenThrough: number;
  unreadRevision: number;
  lastVisited: number;
  pinned: boolean;
};
export type ActivityEntry = {
  id: string;
  key: string;
  at: number;
  kind: 'visited' | 'started' | 'completed' | 'failed' | 'stopped' | 'waiting';
};
export type NotificationEntry = {
  id: string;
  key: string;
  at: number;
  read: boolean;
  unreadRevision: number;
};
export type ExploreState = {
  revision: number;
  threads: Record<string, Reading>;
  settings: ExploreSettings;
  activity: ActivityEntry[];
  notifications?: NotificationEntry[];
};
export const emptyExplore = (): ExploreState => ({
  revision: 0,
  threads: {},
  settings: { host: '', scope: 'all', wallKeys: [], defaultView: 'map' },
  activity: [],
  notifications: [],
});
export type ExploreOperation =
  | { kind: 'notification-record'; key: string; turnId: string }
  | { kind: 'notification-read'; ids: string[]; read: boolean; baseRevision: number }
  | { kind: 'view'; key: string; through: number; baseRevision: number }
  | { kind: 'unread'; key: string }
  | { kind: 'pin'; key: string; value: boolean }
  | { kind: 'wall'; key: string; value: boolean }
  | { kind: 'settings'; patch: Partial<ExploreSettings> }
  | { kind: 'read-many'; entries: { key: string; through: number }[]; baseRevision: number };
