import { AnimatePresence } from 'motion/react';
import { Download, Pause, Play, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';

import { DownloadCard } from '@/components/downloads/DownloadCard';
import { DownloadDetailDialog, openDownloadDetails } from '@/components/downloads/DownloadDetailDialog';
import { ClearHistoryModal } from '@/components/history/ClearHistoryModal';
import { HistoryList } from '@/components/history/HistoryList';
import { useHistory } from '@/components/history/useHistory';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { ListGroup, ListGroupLabel } from '@/components/ui/ListGroup';
import { PageHeader } from '@/components/ui/PageHeader';
import { TextInput } from '@/components/ui/TextInput';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { IS_MOBILE } from '@/lib/platform';
import * as ipc from '@/services/ipc';
import { selectActive, useQueueStore } from '@/stores/useQueueStore';

/**
 * Defined once, outside the component. The rows are memoised, and handlers
 * recreated on every render -- which progress causes several times a second --
 * would make every row re-render on every tick instead of only the one that
 * moved.
 */
const HANDLERS = {
  onPause: (id: string) => void ipc.pauseDownload(id),
  onResume: (id: string) => void ipc.resumeDownload(id),
  onCancel: (id: string) => void ipc.cancelDownload(id),
  onRetry: (id: string) => void ipc.retryDownload(id),
  onRemove: (id: string) => void ipc.removeDownload(id),
  onDetails: openDownloadDetails,
};

/** Where a row's text starts: its padding, the 72px thumbnail, the gap. */
const TEXT_INSET = IS_MOBILE ? 96 : 104;

/** How a removed row leaves; see the same choice in `HistoryList`. */
const LEAVING = IS_MOBILE ? 'sync' : 'popLayout';

/**
 * Everything the user has downloaded or is downloading: what is running,
 * waiting or stopped on top, and what has finished under it.
 *
 * A finished download is on record from the moment it lands, so it is shown
 * from there and left out of the list above.
 */
export function DownloadsPage({ onGoHome }: { onGoHome: () => void }) {
  const { t } = useTranslation();
  const tasks = useQueueStore((state) => state.tasks);

  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query.trim(), 220);
  const { entries, total, loaded, refresh, remove } = useHistory(debouncedQuery);
  const [confirmClear, setConfirmClear] = useState(false);

  // One list, newest first, whatever state a row is in. A task's creation time
  // never changes, so a progress tick rebuilds this array in the same order and
  // no row moves; the sort is stable, so the items of a gallery, queued in the
  // same instant, stay in the order they were queued.
  const { rows, anyRunning, anyPaused, anyStopped } = useMemo(() => {
    const wanted = debouncedQuery.toLowerCase();
    return {
      rows: tasks
        .filter(
          (task) =>
            task.status !== 'completed' &&
            (task.title.toLowerCase().includes(wanted) || task.url.toLowerCase().includes(wanted)),
        )
        .sort((a, b) => b.createdAt - a.createdAt),
      anyRunning: selectActive(tasks).length > 0,
      anyPaused: tasks.some((task) => task.status === 'paused'),
      anyStopped: tasks.some((task) => task.status === 'failed' || task.status === 'canceled'),
    };
  }, [tasks, debouncedQuery]);

  const isEmpty = loaded && rows.length === 0 && entries.length === 0;

  // Only what applies right now.
  const actions = (
    <>
      {anyRunning && (
        <IconButton
          icon={<Pause size={15} />}
          label={t('downloads.pauseAll')}
          onClick={() => void ipc.pauseAllDownloads()}
        />
      )}
      {anyPaused && (
        <IconButton
          icon={<Play size={15} />}
          label={t('downloads.resumeAll')}
          onClick={() => void ipc.resumeAllDownloads()}
        />
      )}
      {(total > 0 || query) && (
        // A phone gives the field the line, ahead of the buttons.
        <div className={IS_MOBILE ? 'order-first min-w-0 flex-1' : 'w-[240px]'}>
          <TextInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('history.search')}
            icon={<Search size={15} />}
            aria-label={t('history.search')}
          />
        </div>
      )}
    </>
  );

  return (
    <div className={cn('mx-auto w-full max-w-[760px] pb-12', IS_MOBILE ? 'px-4' : 'px-6')}>
      <PageHeader title={t('downloads.title')} actions={actions} />

      {isEmpty && (
        <EmptyState
          icon={debouncedQuery ? Search : Download}
          title={debouncedQuery ? t('history.noResults', { query: debouncedQuery }) : t('downloads.emptyTitle')}
          body={debouncedQuery ? undefined : t('downloads.emptyBody')}
          action={
            debouncedQuery ? (
              <Button variant="secondary" onClick={() => setQuery('')}>
                {t('input.clear')}
              </Button>
            ) : (
              <Button variant="secondary" onClick={onGoHome}>
                {t('downloads.goHome')}
              </Button>
            )
          }
        />
      )}

      {rows.length > 0 && (
        <section className="mb-7">
          <SectionHead title={t('downloads.queue')}>
            {anyStopped && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('downloads.clearFinished')}
                onClick={() => void ipc.clearFinishedDownloads()}
              >
                {t('downloads.clear')}
              </Button>
            )}
          </SectionHead>
          {/* `relative` gives a row that is leaving something to be positioned
              against while the rows under it close the gap. */}
          <ListGroup inset={TEXT_INSET} className="relative">
            <AnimatePresence initial={false} mode={LEAVING}>
              {rows.map((task) => (
                <DownloadCard key={task.id} task={task} {...HANDLERS} />
              ))}
            </AnimatePresence>
          </ListGroup>
        </section>
      )}

      {entries.length > 0 && (
        <section>
          <SectionHead title={t('downloads.finished')}>
            <Button size="sm" variant="ghost" onClick={() => setConfirmClear(true)}>
              {t('history.clearAll')}
            </Button>
          </SectionHead>
          <HistoryList entries={entries} onRemove={remove} />
        </section>
      )}

      <ClearHistoryModal
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        onCleared={() => {
          setConfirmClear(false);
          void refresh();
        }}
      />
      <DownloadDetailDialog />
    </div>
  );
}

function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-1 flex h-8 items-center justify-between">
      <ListGroupLabel>{title}</ListGroupLabel>
      {children}
    </div>
  );
}
