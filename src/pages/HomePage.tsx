import { AnimatePresence, motion } from 'motion/react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { readText } from '@tauri-apps/plugin-clipboard-manager';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AnalyzingCard } from '@/components/home/AnalyzingCard';
import { ClipboardSuggestion } from '@/components/home/ClipboardSuggestion';
import { DownloadOptionsPanel } from '@/components/home/DownloadOptionsPanel';
import { ErrorCard } from '@/components/home/ErrorCard';
import { GalleryPicker } from '@/components/home/GalleryPicker';
import { Hero } from '@/components/home/Hero';
import { MediaPreviewCard } from '@/components/home/MediaPreviewCard';
import { PlatformIndicator } from '@/components/home/PlatformIndicator';
import { TrackList } from '@/components/home/TrackList';
import { UrlInput, type UrlInputHandle } from '@/components/home/UrlInput';
import { useLinkAnalysis } from '@/components/home/useLinkAnalysis';
import { useMediaDownload } from '@/components/home/useMediaDownload';
import { useToolInstall } from '@/components/home/useToolInstall';
import { InstallProgress } from '@/components/settings/ToolCard';
import { Button } from '@/components/ui/Button';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/cn';
import { COLLAPSE, FADE, RISE, T, rise } from '@/lib/motion';
import { IS_MOBILE } from '@/lib/platform';
import { isTorrentSource, normalizeSource } from '@/lib/torrent';
import type { SettingsSection } from '@/pages/SettingsPage';
import * as ipc from '@/services/ipc';
import { useAnalysisStore } from '@/stores/useAnalysisStore';
import { offerTorrent } from '@/stores/useNewDownloadStore';
import { useToolsStore } from '@/stores/useToolsStore';
import type { Settings } from '@/types';

/** The result arrives as one object: the preview and its options together. */
const READY = rise(10);

interface HomePageProps {
  settings: Settings;
  onGoToDownloads: () => void;
  /** Settings, opened at `section` when there is one to point at. */
  onOpenSettings: (section?: SettingsSection) => void;
  inputRef: React.RefObject<UrlInputHandle | null>;
}

export function HomePage({
  settings,
  onGoToDownloads,
  onOpenSettings,
  inputRef,
}: HomePageProps) {
  const { t } = useTranslation();

  const url = useAnalysisStore((state) => state.url);
  const phase = useAnalysisStore((state) => state.phase);
  const platform = useAnalysisStore((state) => state.platform);
  const metadata = useAnalysisStore((state) => state.metadata);
  const error = useAnalysisStore((state) => state.error);
  const options = useAnalysisStore((state) => state.options);
  const clipboardSuggestion = useAnalysisStore((state) => state.clipboardSuggestion);
  const setClipboardSuggestion = useAnalysisStore((state) => state.setClipboardSuggestion);
  const setUrl = useAnalysisStore((state) => state.setUrl);
  const setPlatform = useAnalysisStore((state) => state.setPlatform);
  const setOptions = useAnalysisStore((state) => state.setOptions);
  const reset = useAnalysisStore((state) => state.reset);

  const { engineReady, engineMissing, held, startAnalysis } = useLinkAnalysis(settings);
  const engineInstall = useToolsStore((state) => state.installing.engine);
  const { install: installEngine, error: engineInstallError } = useToolInstall('engine');

  // The download itself is the next thing to look at, and going to the screen
  // that shows it says "added" on its own.
  const { tracks, picked, setPicked, pickable, pickingItems, panel } = useMediaDownload(() => {
    reset();
    onGoToDownloads();
  });
  const [dragging, setDragging] = useState(false);

  // Platform detection is a pure function in Rust; debouncing keeps it off the
  // keystroke path without duplicating the host patterns in TypeScript.
  const debouncedUrl = useDebouncedValue(url, 140);
  useEffect(() => {
    let active = true;
    if (!debouncedUrl.trim()) {
      setPlatform('unknown');
      return;
    }
    ipc.detectPlatform(debouncedUrl).then((detected) => {
      if (active) setPlatform(detected);
    });
    return () => {
      active = false;
    };
  }, [debouncedUrl, setPlatform]);

  const clearAll = () => reset();

  const pasteFromClipboard = useCallback(async () => {
    try {
      const text = await readText();
      const normalized = text ? normalizeSource(text) : null;
      if (!normalized) return;
      setUrl(normalized);
      startAnalysis(normalized);
    } catch {
      // Clipboard can be unavailable; the field is still usable by typing.
    }
  }, [setUrl, startAnalysis]);

  // Drag and drop of a link or a text fragment containing one.
  const dropDepth = useRef(0);
  useEffect(() => {
    const onDragEnter = (event: DragEvent) => {
      event.preventDefault();
      dropDepth.current += 1;
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      event.preventDefault();
      dropDepth.current -= 1;
      if (dropDepth.current <= 0) {
        dropDepth.current = 0;
        setDragging(false);
      }
    };
    const onDragOver = (event: DragEvent) => event.preventDefault();
    const onDrop = (event: DragEvent) => {
      event.preventDefault();
      dropDepth.current = 0;
      setDragging(false);

      const text =
        event.dataTransfer?.getData('text/uri-list') || event.dataTransfer?.getData('text/plain');
      const normalized = text ? normalizeSource(text.split('\n')[0] ?? '') : null;
      if (!normalized) return;

      setUrl(normalized);
      startAnalysis(normalized);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [setUrl, startAnalysis]);

  // A dropped file comes as an event of its own, with its path.
  useEffect(() => {
    const pending = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== 'drop') return;
      event.payload.paths.filter(isTorrentSource).forEach(offerTorrent);
    });
    return () => {
      void pending.then((unlisten) => unlisten());
    };
  }, []);

  const openTorrentFile = async () => {
    const selected = await openDialog({
      multiple: true,
      directory: false,
      filters: [{ name: 'Torrent', extensions: ['torrent'] }],
    });
    selected?.forEach(offerTorrent);
  };

  const acceptSuggestion = () => {
    if (!clipboardSuggestion) return;
    setUrl(clipboardSuggestion);
    startAnalysis(clipboardSuggestion);
  };

  // What the user can do about a failure, beyond trying again. A TikTok post
  // behind a sign-in is answered by the browser's session, and the place that
  // says whether one is lent is Connection -- on the desktop, the only build a
  // browser can lend one to. Once a lent session was tried and still refused,
  // there is nothing left to point at.
  const errorAction =
    error?.code === 'engineMissing'
      ? { label: t('setup.installNow'), onClick: () => void installEngine() }
      : error?.code === 'networkBlocked' && IS_MOBILE
        ? { label: t('error.networkBlocked.action'), onClick: () => void ipc.platformOpenAppSettings() }
        : error?.code === 'tiktokSignIn' && !IS_MOBILE
          ? { label: t('error.tiktokSignIn.action'), onClick: () => onOpenSettings('connection') }
          : undefined;

  const isCollapsed = phase !== 'idle';
  // Offered only while there is nothing else to do with the field, and only
  // when accepting it could actually start an analysis.
  const suggestion =
    phase === 'idle' && !url.trim() && engineReady ? clipboardSuggestion : null;

  return (
    <div
      className={cn(
        'relative mx-auto flex w-full max-w-[620px] flex-1 flex-col px-6 py-10',
        // Idle, the input is the only thing to do, so it sits in the middle of
        // the window. Once a result exists the content grows downward from the
        // top instead of pushing the input around.
        isCollapsed ? 'justify-start' : 'justify-center',
      )}
    >
      <motion.div
        // Coming back to a result that is already on screen is not a collapse.
        initial={false}
        animate={{
          height: isCollapsed ? 0 : 'auto',
          opacity: isCollapsed ? 0 : 1,
          marginBottom: isCollapsed ? 0 : 32,
        }}
        transition={T.spatial}
        className="shrink-0 overflow-hidden"
      >
        <Hero />
      </motion.div>

      <div className={cn('shrink-0', isCollapsed && 'pt-6')}>
        <UrlInput
          ref={inputRef}
          value={url}
          onChange={setUrl}
          onSubmit={startAnalysis}
          onClear={clearAll}
          onPaste={pasteFromClipboard}
          // Android's picker hands back no path the backend could open; a
          // magnet link can still be pasted.
          onOpenTorrent={IS_MOBILE ? undefined : () => void openTorrentFile()}
          // A held link is already on its way as far as the user is concerned,
          // so the field says so rather than sitting there looking ignored.
          analyzing={phase === 'analyzing' || held}
        />
      </div>

      {/* One slot, one height: the suggestion takes the platform row's place
          rather than pushing it down, so a link turning up on the clipboard
          does not move the page under the pointer. */}
      <div className="mt-3">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={suggestion ? 'suggestion' : 'platform'}
            variants={FADE}
            initial="initial"
            animate="animate"
            exit="exit"
          >
            {suggestion ? (
              <ClipboardSuggestion
                url={suggestion}
                onAccept={acceptSuggestion}
                onDismiss={() => setClipboardSuggestion(null)}
              />
            ) : (
              <PlatformIndicator platform={platform} />
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {IS_MOBILE && phase === 'idle' && engineReady && !url.trim() && (
        <p className="mt-4 text-center text-[12.5px] leading-relaxed text-fg-faint">
          {t('input.shareHint')}
        </p>
      )}

      {engineMissing && (
        <motion.div
          variants={RISE}
          initial="initial"
          animate="animate"
          className="mt-4 rounded-[var(--radius-card)] border border-card-edge bg-surface p-4"
        >
          <h3 className="text-[14px] font-semibold text-fg">{t('setup.title')}</h3>
          <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">
            {t(IS_MOBILE ? 'setup.bodyMobile' : 'setup.body')}
          </p>
          {engineInstall ? (
            <InstallProgress progress={engineInstall} className="mt-3" />
          ) : (
            <div className="mt-3 flex gap-2">
              <Button variant="primary" size="sm" onClick={() => void installEngine()}>
                {t('setup.installNow')}
              </Button>
              {/* Not the handler itself: the click event would arrive as a section. */}
              <Button variant="ghost" size="sm" onClick={() => onOpenSettings()}>
                {t('nav.settings')}
              </Button>
            </div>
          )}
          {engineInstallError && !engineInstall && (
            <InlineNotice tone="error" className="mt-2.5">
              {engineInstallError}
            </InlineNotice>
          )}
        </motion.div>
      )}

      <div className="mt-5 flex flex-col gap-4">
        <AnimatePresence mode="wait">
          {phase === 'analyzing' && <AnalyzingCard key="analyzing" />}

          {phase === 'error' && error && (
            <ErrorCard
              key="error"
              error={error}
              onRetry={() => startAnalysis(url)}
              extraAction={errorAction}
              // The setup card above reports the same failure while it is showing.
              actionError={
                error.code === 'engineMissing' && !engineMissing ? engineInstallError : null
              }
            />
          )}

          {phase === 'ready' && metadata && (
            <motion.div
              key="ready"
              variants={READY}
              initial="initial"
              animate="animate"
              exit="exit"
              className="flex flex-col gap-4"
            >
              <MediaPreviewCard metadata={metadata} />

              {tracks.length > 0 && (
                <TrackList tracks={tracks} picked={picked} onChange={setPicked} />
              )}

              {/* Closes rather than vanishes when a mode leaves nothing to pick
                  from: the negative margin cancels the column's gap, and the
                  padding inside brings it back within the part that closes, so
                  the panel below slides up instead of jumping. */}
              <AnimatePresence initial={false}>
                {pickingItems && (
                  <motion.div
                    key="gallery"
                    variants={COLLAPSE}
                    initial="initial"
                    animate="animate"
                    exit="exit"
                    className="-mt-4 overflow-hidden"
                  >
                    <div className="pt-4">
                      <GalleryPicker items={pickable} picked={picked} onChange={setPicked} />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>

              <DownloadOptionsPanel
                metadata={metadata}
                options={options}
                onChange={setOptions}
                defaultDownloadDir={settings.downloadDir}
                {...panel}
              />

              <button
                type="button"
                onClick={clearAll}
                className="pressable mx-auto flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] font-medium text-fg-muted hover:text-fg"
              >
                <RotateCcw size={13} />
                {t('preview.startOver')}
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {dragging && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: T.microOut }}
            transition={T.micro}
            className="fixed inset-0 z-[700] flex items-center justify-center bg-scrim backdrop-blur-sm"
          >
            <motion.div
              initial={{ scale: 0.94, y: 8 }}
              animate={{ scale: 1, y: 0 }}
              transition={T.spatial}
              className="rounded-[var(--radius-panel)] border border-card-edge bg-surface px-8 py-6 text-[13.5px] font-medium text-fg shadow-floating"
            >
              {t('input.dropHint')}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
