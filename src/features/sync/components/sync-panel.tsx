import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { FestiveTree } from '@/components/ui/festive-garland';
import { LanguageToggle } from '@/components/ui/language-toggle';
import { ThemeToggle } from '@/components/ui/theme-toggle';
import { useI18n } from '@/hooks/use-i18n';
import type { Translate } from '@/lib/i18n';
import {
  acquireSyncLock,
  clearPartialSync,
  loadPartialSync,
  refreshSyncLock,
  releaseSyncLock,
  saveDataset,
} from '@/lib/storage';
import { formatErrorReport, logSyncEvent } from '@/lib/sync-log';
import {
  isExtensionContext,
  SyncPausedError,
  WestendAuthError,
  WestendFormatError,
  WestendHttpError,
} from '@/lib/westend-client';
import type { Dataset } from '@/types/westend';
import { formatDate, formatTime } from '@/utils/format';
import { collectDataset, type SyncProgress } from '../collect';
import styles from './sync-panel.module.scss';

type SyncPanelProps = {
  /** Data from the previous update, if any. */
  dataset: Dataset | null;
  loaded?: boolean;
  onSynced: (dataset: Dataset) => void;
  onSyncingChange?: (syncing: boolean) => void;
};

class SyncConcurrentError extends Error {
  constructor() {
    super('Another dashboard tab is already syncing');
    this.name = 'SyncConcurrentError';
  }
}

const progressLabel = (progress: SyncProgress, t: Translate) => {
  switch (progress.step) {
    case 'connect':
      return t('progress.connect');
    case 'sales':
      return t('progress.sales');
    case 'portfolio':
      return t('progress.portfolio');
    case 'dates':
      return t('progress.dates');
    case 'shootList':
      return t('progress.shootList');
    case 'shoots':
      return t('progress.shoots');
  }
};

const errorMessage = (error: unknown, t: Translate) => {
  if (error instanceof SyncConcurrentError) return t('sync.errorConcurrent');
  if (error instanceof WestendAuthError) return t('sync.errorAuth');
  if (error instanceof WestendFormatError) {
    // The technical detail tells the author what exactly didn't parse.
    return `${t('sync.errorFormat')} (${error.message})`;
  }
  if (error instanceof WestendHttpError) {
    return t('sync.errorHttp', { status: error.status });
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (/failed to fetch|networkerror|no tab with id|tab was closed/i.test(msg)) {
    return t('sync.errorNetwork');
  }
  return msg;
};

const formatDurationMs = (ms: number): string => {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
};

export const SyncPanel = ({
  dataset,
  loaded = true,
  onSynced,
  onSyncingChange,
}: SyncPanelProps) => {
  const { t } = useI18n();
  const syncedAt = dataset?.syncedAt ?? null;
  const [progress, setProgress] = useState<SyncProgress | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [paused, setPaused] = useState(false);
  const [hasPartial, setHasPartial] = useState(false);
  const [failedStep, setFailedStep] = useState<SyncProgress | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const lockOwnerRef = useRef<string | null>(null);
  const canSync = isExtensionContext();

  useEffect(() => {
    let active = true;
    loadPartialSync()
      .then((p) => {
        if (active) setHasPartial(Boolean(p?.salesAndPortfolio));
      })
      .catch(() => {
        if (active) setHasPartial(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);

  const handleSync = async () => {
    setError(null);
    setPaused(false);
    setFailedStep(null);
    setCopied(false);
    let lastStep = null as SyncProgress | null;
    if (!lockOwnerRef.current) {
      lockOwnerRef.current = `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    const ownerId = lockOwnerRef.current;
    let locked = false;

    const controller = new AbortController();
    abortRef.current = controller;
    onSyncingChange?.(true);
    const onProgressUpdate = (nextProgress: SyncProgress) => {
      if (lastStep?.step !== nextProgress.step) {
        logSyncEvent(
          `step=${nextProgress.step} (0/${nextProgress.total})`,
          nextProgress.step
        );
      }
      lastStep = nextProgress;
      setProgress(nextProgress);
      void refreshSyncLock(ownerId).catch(() => undefined);
    };

    try {
      locked = await acquireSyncLock(ownerId);
      if (!locked) throw new SyncConcurrentError();
      logSyncEvent(hasPartial ? 'resume sync' : 'start sync');
      const next = await collectDataset(
        onProgressUpdate,
        dataset,
        controller.signal
      );
      await saveDataset(next);
      await clearPartialSync().catch(() => undefined);
      logSyncEvent(
        `sync complete: portfolio=${next.portfolio.length}, products=${next.products.length}, shoots=${next.shoots.length}`
      );
      setHasPartial(false);
      onSynced(next);
    } catch (e) {
      if (e instanceof SyncPausedError) {
        logSyncEvent('sync paused by user', lastStep?.step);
        setPaused(true);
        const p = await loadPartialSync().catch(() => null);
        setHasPartial(Boolean(p?.salesAndPortfolio));
      } else {
        const errMsg = e instanceof Error ? e.message : String(e);
        logSyncEvent(`sync failed: ${errMsg}`, lastStep?.step);
        setFailedStep(lastStep);
        setError(e);
        const p = await loadPartialSync().catch(() => null);
        setHasPartial(Boolean(p?.salesAndPortfolio));
      }
    } finally {
      if (locked) await releaseSyncLock(ownerId);
      abortRef.current = null;
      setProgress(null);
      onSyncingChange?.(false);
    }
  };

  const handleCopyReport = async () => {
    const report = formatErrorReport({
      error,
      step: failedStep?.step,
      done: failedStep?.done,
      total: failedStep?.total,
      dataset,
    });
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard API may be blocked in restricted contexts.
    }
  };

  const handlePause = () => {
    abortRef.current?.abort();
  };

  const etaMs =
    progress &&
    progress.avgRequestMs &&
    progress.total > progress.done &&
    progress.total > 1
      ? (progress.total - progress.done) * progress.avgRequestMs
      : null;

  const percent = progress
    ? Math.min(
        100,
        Math.round((progress.done / Math.max(1, progress.total)) * 100)
      )
    : 0;

  return (
    <section className={styles.syncPanel}>
      <div className={styles.syncPanel__row}>
        <h1 className={styles.syncPanel__title}>
          <FestiveTree />
          <span>{t('app.title')}</span>
        </h1>
        <div className={styles.syncPanel__controls}>
          <div className={styles.syncPanel__actions}>
            <LanguageToggle />
            <ThemeToggle />
            <Button
              onClick={handleSync}
              disabled={!loaded || !!progress || !canSync}
            >
              {progress
                ? t('sync.loading')
                : hasPartial
                  ? t('sync.resume')
                  : dataset
                    ? t('sync.quick')
                    : t('sync.first')}
            </Button>
            {progress && (
              <Button variant="secondary" onClick={handlePause}>
                {t('sync.pause')}
              </Button>
            )}
            {syncedAt && (
              <div
                className={styles.syncPanel__updated}
                title={t('sync.updatedAt', {
                  date: formatDate(syncedAt),
                  time: formatTime(syncedAt),
                })}
              >
                <span>{t('sync.updatedLabel')}</span>
                <span>{formatDate(syncedAt)}</span>
              </div>
            )}
          </div>
          {loaded && !syncedAt && (
            <p className={styles.syncPanel__meta}>{t('sync.noData')}</p>
          )}
        </div>
      </div>
      {!canSync && (
        <p className={styles.syncPanel__note}>{t('sync.extensionOnly')}</p>
      )}

      {progress && (
        <div className={styles.syncPanel__progress}>
          <div className={styles.syncPanel__progressLabel}>
            <span>{progressLabel(progress, t)}</span>
            <span>
              {progress.total > 1 && `${progress.done} / ${progress.total}`}
              {etaMs !== null &&
                `${progress.total > 1 ? ' · ' : ''}${t('sync.eta', { time: formatDurationMs(etaMs) })}`}
            </span>
          </div>
          <div className={styles.syncPanel__bar}>
            <div
              className={styles.syncPanel__barFill}
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className={styles.syncPanel__note}>{t('sync.keepOpen')}</p>
        </div>
      )}

      {paused && !progress && (
        <p className={styles.syncPanel__paused}>{t('sync.paused')}</p>
      )}

      {error !== null && (
        <div role="alert" className={styles.syncPanel__error}>
          <p className={styles.syncPanel__errorText}>
            {errorMessage(error, t)}
          </p>
          <button
            type="button"
            className={styles.syncPanel__copyBtn}
            onClick={handleCopyReport}
          >
            {copied ? t('sync.reportCopied') : t('sync.copyReport')}
          </button>
        </div>
      )}
    </section>
  );
};
