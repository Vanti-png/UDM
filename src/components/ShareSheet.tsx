import { AnimatePresence, motion, useDragControls, type PanInfo } from 'motion/react';
import { Check, Maximize2, X } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { DownloadOptionsPanel } from '@/components/home/DownloadOptionsPanel';
import { ErrorCard } from '@/components/home/ErrorCard';
import { GalleryPicker } from '@/components/home/GalleryPicker';
import { TrackList } from '@/components/home/TrackList';
import { useLinkAnalysis } from '@/components/home/useLinkAnalysis';
import { useMediaDownload } from '@/components/home/useMediaDownload';
import { useToolInstall } from '@/components/home/useToolInstall';
import { InstallProgress } from '@/components/settings/ToolCard';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { PlatformBadge } from '@/components/ui/PlatformBadge';
import { Skeleton } from '@/components/ui/Skeleton';
import { openLayers } from '@/hooks/useBackLayer';
import { useThumbnail } from '@/hooks/useThumbnail';
import { useTranslation } from '@/i18n';
import { formatDuration } from '@/lib/format';
import { FADE, T } from '@/lib/motion';
import { displayHost } from '@/lib/url';
import * as ipc from '@/services/ipc';
import { useAnalysisStore } from '@/stores/useAnalysisStore';
import { useToolsStore } from '@/stores/useToolsStore';
import type { MediaMetadata, Settings } from '@/types';

/** How long "added" stands before the panel leaves by itself. */
const DONE_FOR_MS = 1100;

/** The panel has left by now, whether or not its animation says so. */
const GONE_BY_MS = 600;

/** A pull down this far, or this fast, lets the panel go. */
const LET_GO_PX = 110;
const LET_GO_SPEED = 600;

interface ShareSheetProps {
  settings: Settings;
  /** What the system's bars cover, in CSS pixels. */
  insets: { top: number; bottom: number };
  /** What was shared. Null while it is still being fetched from Android. */
  shared: { url: string | null } | null;
  /** The whole app instead, with the link where it has got to. */
  onExpand: () => void;
}

/**
 * What a link shared from another app opens: a panel over that app, not this
 * one in its place. The link is read, the quality chosen and the download
 * started without leaving what the user was looking at; the panel then goes,
 * and the download carries on in the background.
 *
 * Mounted anew for every share (see App), so each starts from the beginning.
 */
export function ShareSheet({ settings, insets, shared, onExpand }: ShareSheetProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const [done, setDone] = useState(false);

  // What the store holds may still be the link before this one.
  const phase = useAnalysisStore((state) =>
    shared?.url && state.url === shared.url ? state.phase : 'idle',
  );
  const metadata = useAnalysisStore((state) => state.metadata);
  const error = useAnalysisStore((state) => state.error);
  const options = useAnalysisStore((state) => state.options);
  const setOptions = useAnalysisStore((state) => state.setOptions);
  const reset = useAnalysisStore((state) => state.reset);

  const { engineReady, engineMissing, startAnalysis } = useLinkAnalysis(settings);
  const engineInstall = useToolsStore((state) => state.installing.engine);
  const { install: installEngine, error: engineInstallError } = useToolInstall('engine');
  const { tracks, picked, setPicked, pickable, pickingItems, panel } = useMediaDownload(() =>
    setDone(true),
  );

  const url = shared?.url ?? null;
  // Once there is an engine to read it with: at once as a rule, after the
  // setup on a phone that has never had one.
  const started = useRef(false);
  useEffect(() => {
    if (!url || !engineReady || started.current) return;
    started.current = true;
    startAnalysis(url);
  }, [engineReady, startAnalysis, url]);

  const dismiss = () => setOpen(false);

  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setOpen(false), DONE_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [done]);

  // Back takes down one thing: a menu open in the panel, or the panel.
  useLayoutEffect(() => {
    window.udSheetBack = () => {
      const layers = openLayers();
      const top = layers[layers.length - 1];
      if (top) top.close();
      else setOpen(false);
    };
    return () => {
      delete window.udSheetBack;
    };
  }, []);

  // Once it is off the screen, and not before: Android takes the window away
  // at once, and the panel would be cut off half way down. The timer is for a
  // phone too busy to finish the animation, where nothing else would ever let
  // the user back to the app underneath.
  const left = useRef(false);
  const gone = useCallback(() => {
    if (left.current) return;
    left.current = true;
    reset();
    void ipc.platformCloseSheet().catch(() => {});
  }, [reset]);
  useEffect(() => {
    if (open) return;
    const timer = window.setTimeout(gone, GONE_BY_MS);
    return () => window.clearTimeout(timer);
  }, [gone, open]);

  const drag = useDragControls();
  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > LET_GO_PX || info.velocity.y > LET_GO_SPEED) dismiss();
  };

  const setup = engineMissing || (phase === 'error' && error?.code === 'engineMissing');
  const view = done
    ? 'done'
    : shared && !shared.url
      ? 'empty'
      : setup
        ? 'setup'
        : phase === 'error' && error
          ? 'error'
          : phase === 'ready' && metadata
            ? 'ready'
            : 'reading';

  return (
    <AnimatePresence onExitComplete={gone}>
      {open && (
        <div key="sheet" className="fixed inset-0 flex items-end justify-center">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: T.spatialOut }}
            transition={T.spatial}
            onClick={dismiss}
            className="absolute inset-0 bg-scrim"
          />
          <motion.section
            role="dialog"
            aria-modal="true"
            aria-label={t('sheet.title')}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%', transition: T.spatialOut }}
            transition={T.spatial}
            drag="y"
            dragListener={false}
            dragControls={drag}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 1 }}
            onDragEnd={onDragEnd}
            style={{ maxHeight: `calc(100% - ${insets.top + 24}px)`, paddingBottom: insets.bottom }}
            className="relative flex w-full max-w-[560px] flex-col rounded-t-[24px] bg-bg shadow-floating"
          >
            {/* The whole top edge is the handle: the bar alone is a few pixels. */}
            <header
              onPointerDown={(event) => drag.start(event)}
              className="shrink-0 touch-none px-4 pt-2.5"
            >
              <div aria-hidden="true" className="mx-auto h-1 w-9 rounded-full bg-fill-active" />
              <div className="mt-1 flex items-center gap-1">
                <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-fg">
                  {t('sheet.title')}
                </h1>
                <IconButton
                  icon={<Maximize2 size={17} />}
                  label={t('sheet.openApp')}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={onExpand}
                />
                <IconButton
                  icon={<X size={19} />}
                  label={t('common.close')}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={dismiss}
                  className="-mr-2"
                />
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-2">
              {/* One view gives way to the next at once. Waiting for the old one to
                  fade out first would leave what was found behind an animation
                  that a busy phone may never get round to finishing. */}
              <motion.div key={view} variants={FADE} initial="initial" animate="animate">
                {view === 'reading' && <Reading url={url} />}

                {view === 'empty' && (
                  <p className="py-6 text-center text-[14px] leading-relaxed text-fg-muted">
                    {t('sheet.noLink')}
                  </p>
                )}

                {view === 'setup' && (
                  <div className="pb-1">
                    <h2 className="text-[15px] font-semibold text-fg">{t('setup.title')}</h2>
                    <p className="mt-1.5 text-[13.5px] leading-relaxed text-fg-muted">
                      {t('setup.bodyMobile')}
                    </p>
                    {engineInstall ? (
                      <InstallProgress progress={engineInstall} className="mt-4" />
                    ) : (
                      <Button
                        variant="cta"
                        size="lg"
                        fullWidth
                        className="mt-4"
                        onClick={() => void installEngine()}
                      >
                        {t('setup.installNow')}
                      </Button>
                    )}
                    {engineInstallError && !engineInstall && (
                      <InlineNotice tone="error" className="mt-2.5">
                        {engineInstallError}
                      </InlineNotice>
                    )}
                  </div>
                )}

                {view === 'error' && error && (
                  <ErrorCard
                    error={error}
                    onRetry={url ? () => startAnalysis(url) : undefined}
                    extraAction={
                      error.code === 'networkBlocked'
                        ? {
                            label: t('error.networkBlocked.action'),
                            onClick: () => void ipc.platformOpenAppSettings(),
                          }
                        : undefined
                    }
                  />
                )}

                {view === 'ready' && metadata && (
                  <div className="flex flex-col gap-4">
                    <Summary metadata={metadata} />
                    {tracks.length > 0 && (
                      <TrackList tracks={tracks} picked={picked} onChange={setPicked} />
                    )}
                    {pickingItems && (
                      <GalleryPicker items={pickable} picked={picked} onChange={setPicked} />
                    )}
                    <DownloadOptionsPanel
                      compact
                      metadata={metadata}
                      options={options}
                      onChange={setOptions}
                      defaultDownloadDir={settings.downloadDir}
                      {...panel}
                    />
                  </div>
                )}

                {view === 'done' && (
                  <div role="status" className="flex flex-col items-center gap-3 py-7 text-center">
                    <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-fg">
                      <Check size={24} aria-hidden="true" />
                    </span>
                    <p className="text-[15px] font-medium text-fg">{t('sheet.queued')}</p>
                  </div>
                )}
              </motion.div>
            </div>
          </motion.section>
        </div>
      )}
    </AnimatePresence>
  );
}

/** One line of what was found; Home's large picture would fill the panel. */
function Summary({ metadata }: { metadata: MediaMetadata }) {
  const { src, failed } = useThumbnail(metadata.thumbnailUrl);
  const facts = [
    metadata.creator,
    metadata.durationSec != null ? formatDuration(metadata.durationSec) : null,
  ].filter(Boolean);

  return (
    <div className="flex items-center gap-3">
      <div className="relative size-16 shrink-0 overflow-hidden rounded-[12px] bg-fill">
        {src && !failed ? (
          <img src={src} alt="" className="size-full object-cover" />
        ) : (
          <div className="flex size-full items-center justify-center">
            <PlatformBadge platform={metadata.platform} />
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="line-clamp-2 text-[15px] font-medium leading-snug text-fg">{metadata.title}</p>
        {facts.length > 0 && (
          <p className="mt-0.5 truncate text-[13px] text-fg-muted">{facts.join(' · ')}</p>
        )}
      </div>
    </div>
  );
}

/** The shape of what is coming, so the panel hardly moves when it does. */
function Reading({ url }: { url: string | null }) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" aria-label={t('analyze.analyzing')}>
      <div className="flex items-center gap-3">
        <Skeleton className="size-16 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-medium text-fg">{t('analyze.analyzing')}</p>
          {url && <p className="mt-0.5 truncate text-[13px] text-fg-muted">{displayHost(url)}</p>}
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
      <Skeleton className="mt-4 h-13" rounded="lg" />
    </div>
  );
}
