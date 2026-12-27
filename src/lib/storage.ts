import type {
  Dataset,
  HiddenChartYears,
  ManualShoot,
  ShootMerges,
} from '@/types/westend';

const DATASET_KEY = 'dataset';
const MANUAL_SHOOTS_KEY = 'manualShoots';
const SHOOT_MERGES_KEY = 'shootMerges';
const HIDDEN_CHART_YEARS_KEY = 'hiddenChartYears';
const PARTIAL_SYNC_KEY = 'partialSync';
const PARTIAL_SYNC_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SYNC_LOCK_KEY = 'syncLock';
const SYNC_LOCK_TTL_MS = 2 * 60 * 1000;

export type WestendPartialSync = {
  updatedAt: number;
  providerUuid?: string;
  salesAndPortfolio?: Omit<Dataset, 'shoots' | 'shootsError'>;
  fetchedShoots?: Record<string, string[]>;
};

type SyncLock = {
  ownerId: string;
  updatedAt: number;
};

// Outside the extension (plain `npm run dev`) chrome.storage is unavailable,
// so fall back to localStorage to keep the UI usable while developing.
const hasChromeStorage = () =>
  typeof chrome !== 'undefined' && !!chrome.storage?.local;

const read = async <T>(key: string): Promise<T | null> => {
  if (hasChromeStorage()) {
    const stored = await chrome.storage.local.get(key);
    return (stored[key] as T | undefined) ?? null;
  }
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
};

const write = async (key: string, value: unknown): Promise<void> => {
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ [key]: value });
    return;
  }
  localStorage.setItem(key, JSON.stringify(value));
};

export const loadDataset = () => read<Dataset>(DATASET_KEY);

export const saveDataset = (dataset: Dataset) => write(DATASET_KEY, dataset);

export const loadManualShoots = async () =>
  (await read<ManualShoot[]>(MANUAL_SHOOTS_KEY)) ?? [];

export const saveManualShoots = (shoots: ManualShoot[]) =>
  write(MANUAL_SHOOTS_KEY, shoots);

export const loadShootMerges = async () =>
  (await read<ShootMerges>(SHOOT_MERGES_KEY)) ?? {};

export const saveShootMerges = (merges: ShootMerges) =>
  write(SHOOT_MERGES_KEY, merges);

export const loadHiddenChartYears = async () =>
  (await read<HiddenChartYears>(HIDDEN_CHART_YEARS_KEY)) ?? {};

export const saveHiddenChartYears = (hidden: HiddenChartYears) =>
  write(HIDDEN_CHART_YEARS_KEY, hidden);

export const loadPartialSync = async (): Promise<WestendPartialSync | null> => {
  const data = await read<WestendPartialSync>(PARTIAL_SYNC_KEY);
  if (!data) return null;
  if (Date.now() - data.updatedAt > PARTIAL_SYNC_TTL_MS) {
    await clearPartialSync();
    return null;
  }
  return data;
};

export const savePartialSync = (partial: WestendPartialSync) =>
  write(PARTIAL_SYNC_KEY, partial);

export const clearPartialSync = async (): Promise<void> => {
  if (hasChromeStorage()) {
    await chrome.storage.local.remove(PARTIAL_SYNC_KEY);
  }
  try {
    localStorage.removeItem(PARTIAL_SYNC_KEY);
  } catch {
    // Storage unavailable.
  }
};

export const acquireSyncLock = async (ownerId: string): Promise<boolean> => {
  const existing = await read<SyncLock>(SYNC_LOCK_KEY);
  if (
    existing &&
    existing.ownerId !== ownerId &&
    Date.now() - existing.updatedAt < SYNC_LOCK_TTL_MS
  ) {
    return false;
  }
  await write(SYNC_LOCK_KEY, { ownerId, updatedAt: Date.now() });
  return true;
};

export const refreshSyncLock = async (ownerId: string): Promise<void> => {
  const existing = await read<SyncLock>(SYNC_LOCK_KEY);
  if (!existing || existing.ownerId === ownerId) {
    await write(SYNC_LOCK_KEY, { ownerId, updatedAt: Date.now() });
  }
};

export const releaseSyncLock = async (ownerId: string): Promise<void> => {
  try {
    const existing = await read<SyncLock>(SYNC_LOCK_KEY);
    if (existing && existing.ownerId !== ownerId) return;
    if (hasChromeStorage()) {
      await chrome.storage.local.remove(SYNC_LOCK_KEY);
    }
    try {
      localStorage.removeItem(SYNC_LOCK_KEY);
    } catch {
      // Storage unavailable.
    }
  } catch {
    // Ignore cleanup errors.
  }
};

/**
 * Removes everything the extension keeps in this browser: synced data, the
 * user's own shoots and joins, hidden chart years, and the theme /
 * language choice.
 */
export const clearAllData = async (): Promise<void> => {
  if (hasChromeStorage()) await chrome.storage.local.clear();
  try {
    localStorage.clear();
  } catch {
    // Nothing stored there, or storage unavailable.
  }
};
