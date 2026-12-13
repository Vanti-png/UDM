import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { Download, Magnet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/Button';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { ListGroup } from '@/components/ui/ListGroup';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { errorCopy, useTranslation } from '@/i18n';
import { formatBytes, truncateMiddle } from '@/lib/format';
import { isMagnet, torrentName } from '@/lib/torrent';
import * as ipc from '@/services/ipc';
import { useNewDownloadStore, type PendingFile } from '@/stores/useNewDownloadStore';
import type { AppErrorInfo, DownloadRequest, Settings, TorrentInfo } from '@/types';

interface TorrentDialogProps {
  file: PendingFile;
  open: boolean;
  count: number;
  settings: Settings;
  onQueued: () => void;
}

/**
 * The New download dialog for a torrent: what is in it, which of it to take
 * and where it goes. A magnet link only names its torrent, so its files have
 * to be asked for from the people sharing it, which can take a while.
 */
export function TorrentDialog({ file, open, count, settings, onQueued }: TorrentDialogProps) {
  const { t } = useTranslation();
  const dismiss = useNewDownloadStore((state) => state.dismiss);

  const [info, setInfo] = useState<TorrentInfo | null>(null);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [folder, setFolder] = useState(settings.downloadDir);
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);

  useEffect(() => {
    let live = true;
    setError(null);
    ipc
      .inspectTorrent(file.url, file.source)
      .then((found) => {
        if (!live) return;
        setInfo(found);
        setPicked(new Set(found.files.map((entry) => entry.index)));
      })
      .catch((caught) => {
        if (live) setError(ipc.toAppError(caught));
      });
    return () => {
      live = false;
    };
  }, [file.url, file.source, attempt]);

  const close = () => {
    if (!submitting) dismiss(file.id);
  };

  const pickFolder = async () => {
    const selected = await openDialog({ directory: true, multiple: false, defaultPath: folder });
    if (typeof selected === 'string') setFolder(selected);
  };

  const all = info !== null && picked.size === info.files.length;

  const toggle = (index: number) =>
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  const start = async () => {
    if (sending.current || !info || picked.size === 0) return;
    sending.current = true;
    setSubmitting(true);
    setError(null);
    const request: DownloadRequest = {
      url: file.url,
      mode: settings.defaultMode,
      quality: settings.defaultQuality,
      videoFormatId: null,
      audioFormatId: null,
      container: null,
      watermark: 'any',
      outputDir: folder === settings.downloadDir ? null : folder,
      title: info.name,
      thumbnailUrl: null,
      platform: 'torrent',
      audioLanguage: null,
      source: file.source,
      torrent: {
        infoHash: info.infoHash,
        onlyFiles: all ? null : [...picked].sort((a, b) => a - b),
      },
    };
    try {
      await ipc.enqueueDownload(request);
      dismiss(file.id);
      if (count <= 1) onQueued();
    } catch (caught) {
      setError(ipc.toAppError(caught));
      setSubmitting(false);
      sending.current = false;
    }
  };

  const size = info
    ? info.files.reduce((sum, entry) => (picked.has(entry.index) ? sum + entry.size : sum), 0)
    : 0;
  const errorText = error ? errorCopy(error) : null;

  return (
    <Modal
      open={open}
      onClose={close}
      width={560}
      closeLabel={t('newDownload.cancel')}
      title={t('torrent.title')}
      description={
        <span className="flex items-center gap-1.5">
          <Magnet size={13} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{info?.name ?? torrentName(file.fileName ?? file.url)}</span>
          {count > 1 && (
            <span className="ml-auto shrink-0 tabular-nums text-fg-faint">
              {t('newDownload.queueCount', { index: '1', count: String(count) })}
            </span>
          )}
        </span>
      }
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={submitting}>
            {t('newDownload.cancel')}
          </Button>
          {error && !info ? (
            <Button variant="primary" onClick={() => setAttempt((value) => value + 1)} data-autofocus>
              {t('downloads.retry')}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={<Download size={15} />}
              loading={submitting}
              disabled={!info || picked.size === 0}
              onClick={() => void start()}
            >
              {t('newDownload.start')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 pb-1">
        {!info && !error && (
          <div role="status" className="flex items-center gap-2.5 py-4 text-[13px] text-fg-muted">
            <Spinner size={15} />
            {t(isMagnet(file.url) ? 'torrent.resolving' : 'torrent.reading')}
          </div>
        )}

        {info && info.files.length > 1 && (
          <section>
            <div className="mb-2 flex items-center justify-between gap-3 px-1">
              <h3 className="tabular text-[13px] font-semibold text-fg-muted">
                {t('torrent.files', { picked: picked.size, count: info.files.length })}
              </h3>
              <button
                type="button"
                onClick={() =>
                  setPicked(all ? new Set() : new Set(info.files.map((entry) => entry.index)))
                }
                className="pressable rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-accent"
              >
                {all ? t('tracks.selectNone') : t('tracks.selectAll')}
              </button>
            </div>
            <ListGroup tone="fill" className="max-h-[260px] overflow-y-auto!">
              {info.files.map((entry) => (
                <label
                  key={entry.index}
                  className="flex cursor-pointer items-center gap-3 px-4 py-2 text-[13px] [contain-intrinsic-size:auto_36px] [content-visibility:auto] hover:bg-fill"
                >
                  <input
                    type="checkbox"
                    checked={picked.has(entry.index)}
                    onChange={() => toggle(entry.index)}
                    className="size-4 shrink-0 accent-accent"
                  />
                  <span className="min-w-0 flex-1 truncate text-fg" title={entry.path}>
                    {entry.path}
                  </span>
                  <span className="tabular shrink-0 text-fg-muted">{formatBytes(entry.size)}</span>
                </label>
              ))}
            </ListGroup>
          </section>
        )}

        {info && (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
              <dt className="text-fg-muted">{t('newDownload.size')}</dt>
              <dd className="tabular text-fg">{formatBytes(size)}</dd>
              <dt className="self-center text-fg-muted">{t('newDownload.saveTo')}</dt>
              <dd className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-fg" title={folder}>
                  {truncateMiddle(folder, 44)}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void pickFolder()}
                  disabled={submitting}
                >
                  {t('newDownload.change')}
                </Button>
              </dd>
            </dl>
            <p className="text-[12.5px] leading-relaxed text-fg-muted">{t('torrent.sharing')}</p>
          </>
        )}

        {errorText && (
          <InlineNotice tone="error">{`${errorText.title}. ${errorText.message}`}</InlineNotice>
        )}
      </div>
    </Modal>
  );
}
