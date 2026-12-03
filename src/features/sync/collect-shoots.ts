import {
  INGESTION_NEO_ORIGIN,
  INGESTION_ORIGIN,
  openSession,
  SyncPausedError,
  throwIfAborted,
  WESTEND_AVG_REQ_MS,
  WestendAuthError,
  type WestendSession,
} from '@/lib/westend-client';
import type { Shoot, SubmissionStats, SubmissionSystem } from '@/types/westend';
import {
  fetchSubmissionList,
  fetchSubmissionPhotos,
  submissionStartPath,
  type SubmissionSummary,
} from './api/submissions-api';

const ORIGINS: Record<SubmissionSystem, string> = {
  old: INGESTION_ORIGIN,
  new: INGESTION_NEO_ORIGIN,
};
const SYSTEMS: SubmissionSystem[] = ['old', 'new'];

export const shootId = (system: SubmissionSystem, number: number) =>
  `${system}:${number}`;

const CHECKPOINT_EVERY = 10;

export type ShootsProgress = (
  step: 'shootList' | 'shoots',
  done: number,
  total: number,
  avgRequestMs?: number
) => void;

export type ShootsResult = {
  shoots: Shoot[];
  submissionStats: SubmissionStats;
  error: 'auth' | 'other' | null;
};

/**
 * Submissions that are shoots: with accepted images, and not withdrawn
 * (a withdrawn submission never went on sale).
 */
export const isShootSubmission = (s: {
  acceptedCount: number;
  state: string | null;
}) => s.acceptedCount > 0 && s.state !== 'WITHDRAWN';

/** A submission's images can only change while it is new to us or changed. */
const isUnchanged = (previous: Shoot | undefined, s: SubmissionSummary) =>
  !!previous &&
  previous.acceptedCount === s.acceptedCount &&
  previous.state === s.state;

/**
 * Submissions from both submission systems, with the IDs of their accepted
 * images. A submission's page is loaded only when it is new or its state or
 * number of accepted images changed since the previous update.
 *
 * A system that can't be reached (e.g. not logged in there) keeps the
 * submissions from the previous update and is reported in `error`.
 */
export const collectShoots = async (
  previous: Shoot[],
  onProgress: ShootsProgress,
  signal?: AbortSignal,
  savedFetched?: Record<string, string[]>,
  onCheckpoint?: (fetched: Record<string, string[]>) => Promise<void>
): Promise<ShootsResult> => {
  const previousById = new Map(previous.map((s) => [s.id, s]));
  const sessions: Partial<Record<SubmissionSystem, WestendSession>> = {};
  const lists: Partial<Record<SubmissionSystem, SubmissionSummary[]>> = {};
  let error: ShootsResult['error'] = null;

  const fail = (e: unknown) => {
    error =
      e instanceof WestendAuthError && error !== 'other' ? 'auth' : 'other';
  };

  try {
    // 1. Both submission lists.
    for (const [i, system] of SYSTEMS.entries()) {
      throwIfAborted(signal);
      onProgress('shootList', i, SYSTEMS.length, WESTEND_AVG_REQ_MS);
      try {
        const session = await openSession(
          ORIGINS[system],
          submissionStartPath[system],
          signal
        );
        sessions[system] = session;
        lists[system] = await fetchSubmissionList(session, system);
      } catch (e) {
        if (e instanceof SyncPausedError) throw e;
        fail(e);
      }
    }

    // 2. Images of new or changed submissions.
    const fetched = new Map<string, string[]>(
      Object.entries(savedFetched ?? {})
    );
    const withImages = SYSTEMS.flatMap((system) =>
      (lists[system] ?? []).filter(isShootSubmission)
    );
    const toFetch = withImages.filter(
      (s) =>
        !isUnchanged(previousById.get(shootId(s.system, s.number)), s) &&
        !fetched.has(shootId(s.system, s.number))
    );
    let newlyFetched = 0;
    for (const [i, s] of toFetch.entries()) {
      throwIfAborted(signal);
      onProgress('shoots', i, toFetch.length, WESTEND_AVG_REQ_MS);
      const session = sessions[s.system];
      if (!session) continue;
      try {
        fetched.set(
          shootId(s.system, s.number),
          await fetchSubmissionPhotos(session, s.system, s.number)
        );
        newlyFetched++;
        if (newlyFetched % CHECKPOINT_EVERY === 0) {
          await onCheckpoint?.(Object.fromEntries(fetched));
        }
      } catch (e) {
        if (e instanceof SyncPausedError) {
          if (newlyFetched > 0) {
            await onCheckpoint?.(Object.fromEntries(fetched));
          }
          throw e;
        }
        fail(e);
      }
    }

    const shoots: Shoot[] = [];
    const submissionStats: SubmissionStats = {
      shoots: 0,
      submitted: 0,
      accepted: 0,
      rejected: 0,
    };
    for (const system of SYSTEMS) {
      const list = lists[system];
      if (!list) {
        // Not reachable this time: keep what the previous update found.
        const prevSystem = previous.filter((s) => s.system === system);
        shoots.push(...prevSystem);
        for (const s of prevSystem) {
          submissionStats.shoots++;
          submissionStats.submitted += Math.max(
            s.submittedCount ?? 0,
            s.acceptedCount + (s.rejectedCount ?? 0)
          );
          submissionStats.accepted += s.acceptedCount;
          submissionStats.rejected += s.rejectedCount ?? 0;
        }
        continue;
      }
      for (const s of list) {
        submissionStats.shoots++;
        submissionStats.submitted += Math.max(
          s.submittedCount,
          s.acceptedCount + s.rejectedCount
        );
        submissionStats.accepted += s.acceptedCount;
        submissionStats.rejected += s.rejectedCount;
      }
      for (const s of list.filter(isShootSubmission)) {
        const id = shootId(system, s.number);
        const photoIds = fetched.get(id) ?? previousById.get(id)?.photoIds;
        if (!photoIds) continue;
        shoots.push({
          id,
          system,
          number: s.number,
          title: s.title,
          state: s.state,
          acceptedCount: s.acceptedCount,
          submittedCount: s.submittedCount,
          rejectedCount: s.rejectedCount,
          updatedAt: s.updatedAt,
          photoIds,
        });
      }
    }
    return { shoots, submissionStats, error };
  } finally {
    for (const session of Object.values(sessions)) await session?.close();
  }
};
