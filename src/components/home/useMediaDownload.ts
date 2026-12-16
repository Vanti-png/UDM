import { useEffect, useState } from 'react';

import { errorCopy, useTranslation } from '@/i18n';
import {
  galleryDownloadLabel,
  pickableItems,
  pickedOf,
  pickedPositions,
} from '@/lib/gallerySelection';
import { IS_MOBILE } from '@/lib/platform';
import * as ipc from '@/services/ipc';
import { useAnalysisStore } from '@/stores/useAnalysisStore';
import type { AppErrorInfo, DownloadRequest } from '@/types';

/**
 * The link that was read: what of it is to be downloaded, and downloading it.
 * Shared by Home and by the panel a link shared on a phone opens.
 */
export function useMediaDownload(onQueued: () => void) {
  const { t } = useTranslation();
  const metadata = useAnalysisStore((state) => state.metadata);
  const handoff = useAnalysisStore((state) => state.handoff);
  const options = useAnalysisStore((state) => state.options);

  const [submitting, setSubmitting] = useState(false);
  // Why the last press of Download did not queue anything.
  const [enqueueError, setEnqueueError] = useState<string | null>(null);
  useEffect(() => setEnqueueError(null), [metadata]);

  // What will be downloaded of an album's songs or a post's items: all of
  // them until the list says otherwise.
  const tracks = metadata?.tracks ?? [];
  const items = metadata?.items ?? [];
  const [picked, setPicked] = useState<Set<number>>(new Set());
  useEffect(() => {
    const listed = metadata?.tracks.length ? metadata.tracks : (metadata?.items ?? []);
    setPicked(new Set(listed.map((entry) => entry.position)));
  }, [metadata]);
  const isGallery = tracks.length === 0 && items.length > 1;
  // What this mode can take from it -- see `pickableItems`.
  const pickable = pickableItems(items, options.mode);
  const pickingItems = isGallery && pickable.length > 1;
  const pickedCount = pickedOf(pickable, picked).length;

  const buildRequest = (): DownloadRequest | null => {
    if (!metadata) return null;
    return {
      url: metadata.canonicalUrl || metadata.url,
      mode: options.mode,
      quality: options.quality,
      videoFormatId: options.advanced ? options.videoFormatId : null,
      audioFormatId: options.advanced ? options.audioFormatId : null,
      container: options.container,
      watermark: options.watermark,
      outputDir: options.outputDir,
      title: metadata.title,
      thumbnailUrl: metadata.thumbnailUrl,
      platform: metadata.platform,
      audioLanguage: options.audioLanguage,
      // A link from the browser extension is fetched the way its page fetched
      // it, as its analysis was.
      source: handoff?.source ?? null,
    };
  };

  // The plain-language pair from the dictionary, keyed by the error code, with
  // the backend's English text as the fallback -- here as a single line.
  const describeError = (info: AppErrorInfo) => {
    const { title, message } = errorCopy(info, IS_MOBILE);
    return `${title}. ${message}`;
  };

  const startDownload = async () => {
    const request = buildRequest();
    if (!request) return;

    setSubmitting(true);
    setEnqueueError(null);
    try {
      // A carousel or album becomes one task per item, so each gets its own
      // progress, retry and history row. Only what is ticked is queued, by
      // position and in the post's order -- all of them named one by one, so
      // a post that changed since it was shown is refused, not guessed at.
      if (tracks.length > 0) await ipc.enqueueGallery(request, [...picked].sort((a, b) => a - b));
      else if (pickingItems) await ipc.enqueueGallery(request, pickedPositions(pickable, picked));
      // One item of a gallery has what this mode asks for: that one.
      else if (isGallery && pickable.length === 1) {
        await ipc.enqueueGallery(request, [pickable[0]!.position]);
      }
      // A single item, or a photo post asked for its sound alone: the post's
      // own formats carry the soundtrack.
      else await ipc.enqueueDownload(request);

      onQueued();
    } catch (caught) {
      setEnqueueError(describeError(ipc.toAppError(caught)));
    } finally {
      setSubmitting(false);
    }
  };

  return {
    tracks,
    picked,
    setPicked,
    pickable,
    pickingItems,
    /** What `DownloadOptionsPanel` is told about all of the above. */
    panel: {
      submitting,
      onDownload: () => void startDownload(),
      downloadError: enqueueError,
      downloadLabel:
        tracks.length > 0
          ? t('action.downloadCount', { n: picked.size })
          : pickingItems
            ? galleryDownloadLabel(pickable, picked)
            : undefined,
      nothingPicked: tracks.length > 0 ? picked.size === 0 : pickingItems && pickedCount === 0,
      // The line describes the first item, which says nothing about a pick
      // from a post whose items need not be alike.
      showPlan: !pickingItems,
    },
  };
}
