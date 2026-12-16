import { useCallback, useEffect, useRef, useState } from 'react';

import { isTorrentSource } from '@/lib/torrent';
import { useAnalysisStore } from '@/stores/useAnalysisStore';
import { offerTorrent } from '@/stores/useNewDownloadStore';
import { useToolsStore } from '@/stores/useToolsStore';
import type { Settings } from '@/types';

/**
 * Reading a link, and what it needs first: the engine that does the reading.
 * Shared by Home and by the panel a link shared on a phone opens.
 */
export function useLinkAnalysis(settings: Settings) {
  const analyze = useAnalysisStore((state) => state.analyze);
  const reset = useAnalysisStore((state) => state.reset);
  const tools = useToolsStore((state) => state.tools);
  const checkingTools = useToolsStore((state) => state.checking);

  const engineReady = tools?.engine.available ?? false;
  const engineMissing = !engineReady && tools != null && !checkingTools;
  /** The first discovery pass has not answered yet, either way. */
  const engineUnknown = tools == null || checkingTools;
  /** A link submitted before that answer came, waiting for it. */
  const [heldTarget, setHeldTarget] = useState<string | null>(null);

  const startAnalysis = useCallback(
    (target: string) => {
      // A torrent is not analysed: its files are listed in the New download
      // dialog, and the field is done with it.
      if (isTorrentSource(target)) {
        reset();
        offerTorrent(target);
        return;
      }
      // Discovery runs a subprocess per tool and takes about a second, and
      // refusing a link during it threw away the paste that prompted it. The
      // link is kept instead, and analysed the moment the engine reports in.
      if (engineUnknown) {
        setHeldTarget(target);
        return;
      }
      setHeldTarget(null);
      // A missing engine is left to the analysis to report: that is the path
      // that puts Install on screen, and that retries itself below once the
      // engine is there.
      void analyze(target, {
        mode: settings.defaultMode,
        quality: settings.defaultQuality,
        container: settings.defaultContainer,
        outputDir: null,
      });
    },
    [analyze, engineUnknown, reset, settings.defaultContainer, settings.defaultMode, settings.defaultQuality],
  );

  // An analysis that failed only because the engine was missing is retried the
  // moment the engine appears, wherever it was installed from. Otherwise the
  // error card would keep saying "missing" about a tool that is now there.
  const wasEngineReady = useRef(engineReady);
  useEffect(() => {
    const appeared = engineReady && !wasEngineReady.current;
    wasEngineReady.current = engineReady;
    if (!appeared) return;

    // Whatever was submitted while discovery was still running goes first.
    if (heldTarget) {
      startAnalysis(heldTarget);
      return;
    }

    const current = useAnalysisStore.getState();
    if (current.phase === 'error' && current.error?.code === 'engineMissing' && current.url.trim()) {
      startAnalysis(current.url);
    }
  }, [engineReady, heldTarget, startAnalysis]);

  // A pass that ends with no engine hands the link to the card that offers to
  // install one, rather than holding it for something that is not coming.
  useEffect(() => {
    if (engineMissing) setHeldTarget(null);
  }, [engineMissing]);

  return { engineReady, engineMissing, held: heldTarget !== null, startAnalysis };
}
