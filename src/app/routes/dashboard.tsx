import { useEffect, useState } from 'react';
import { StatsView } from '@/features/stats';
import { ClearData, SyncPanel } from '@/features/sync';
import { useI18n } from '@/hooks/use-i18n';
import { loadDataset } from '@/lib/storage';
import type { Dataset } from '@/types/westend';
import styles from './dashboard.module.scss';

export const DashboardRoute = () => {
  const { t } = useI18n();
  const [dataset, setDataset] = useState<Dataset | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    let active = true;
    loadDataset()
      .then((stored) => {
        if (!active) return;
        setDataset(stored);
        setLoaded(true);
      })
      .catch(() => {
        if (active) setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className={styles.dashboard}>
      <SyncPanel
        dataset={dataset}
        loaded={loaded}
        onSynced={setDataset}
        onSyncingChange={setIsSyncing}
      />
      {loaded && dataset && <StatsView dataset={dataset} />}
      {loaded && dataset && <ClearData disabled={isSyncing} />}
      {loaded && !dataset && (
        <div className={styles.dashboard__empty}>
          <p>{t('dashboard.empty')}</p>
        </div>
      )}
    </div>
  );
};
