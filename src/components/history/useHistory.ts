import { useCallback, useEffect, useRef, useState } from 'react';

import * as ipc from '@/services/ipc';
import { useQueueStore } from '@/stores/useQueueStore';
import type { HistoryEntry } from '@/types';

const PAGE_SIZE = 60;

/**
 * The finished downloads matching `query`, newest first, and how many there
 * are in all. Read again whenever another download finishes.
 */
export function useHistory(query: string) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // A count rather than the list, which changes several times a second while
  // anything is downloading.
  const finished = useQueueStore(
    (state) => state.tasks.filter((task) => task.status === 'completed').length,
  );

  // Only the newest read may answer: a slow one for an earlier search would
  // otherwise land over the one on screen.
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    try {
      const [rows, count] = await Promise.all([
        ipc.listHistory(query || undefined, PAGE_SIZE, 0),
        ipc.countHistory(),
      ]);
      if (read !== latest.current) return;
      setEntries(rows);
      setTotal(count);
    } catch {
      // An unreadable history looks like an empty one.
    } finally {
      if (read === latest.current) setLoaded(true);
    }
  }, [query]);

  useEffect(() => {
    void refresh();
  }, [refresh, finished]);

  // Stable, so typing in the search field does not re-render every row.
  const remove = useCallback(async (id: number) => {
    await ipc.deleteHistoryEntry(id);
    setEntries((rows) => rows.filter((row) => row.id !== id));
    setTotal((value) => Math.max(0, value - 1));
  }, []);

  return { entries, total, loaded, refresh, remove };
}
