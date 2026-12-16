import { ContentObserver } from './observer';
import { ShortsBlocker } from './shorts';
import { ContinuationNudger } from './continuation';
import { showEmptyFeedBanner, removeEmptyFeedBanner } from './emptyBanner';
import { showFeedLoader, hideFeedLoader } from './feedLoader';
import { SELECTORS } from './selectors';
import { getSettings, subscribeSettings } from '../platform/settingsStore';
import { detectSurface, getSurfaceMode, onSurfaceNavigation } from './surfaces';
import { classifyVideo } from '../core/classify/classifier';
import { evaluatePipeline } from '../core/pipeline/pipeline';
import { DiversitySessionState } from '../core/pipeline/diversity/diversitySession';
import {
  getImpressionsCountInWindow,
  recordImpression,
  isVideoSeen,
  getCachedEnrichment,
  setCachedEnrichment
} from '../platform/cacheDb';
import { EnrichmentQueue } from '../enrichment/enrichmentQueue';
import { WatchPageProvider } from '../enrichment/watchPageProvider';
import { EnrichedMetadata } from '../enrichment/types';
import { Settings, VideoMeta, Decision } from '../core/types';

let currentSettings: Settings | null = null;
let observer: ContentObserver | null = null;
let shortsBlocker: ShortsBlocker | null = null;
let continuationNudger = new ContinuationNudger();
let diversitySession = new DiversitySessionState(detectSurface());
let showUnfilteredOnceSession = false;

const watchPageProvider = new WatchPageProvider();
const enrichmentQueue = new EnrichmentQueue(watchPageProvider);

function mergeEnrichment(meta: VideoMeta, enriched: EnrichedMetadata | null): void {
  if (!enriched) return;
  if (enriched.description && !meta.description) meta.description = enriched.description;
  if (enriched.tags && enriched.tags.length > 0 && !meta.tags) meta.tags = enriched.tags;
  if (enriched.topicCategories && enriched.topicCategories.length > 0 && !meta.topicCategories) {
    meta.topicCategories = enriched.topicCategories;
  }
  if (enriched.ytCategoryId && !meta.ytCategoryId) meta.ytCategoryId = enriched.ytCategoryId;
  if (enriched.durationSec && meta.durationSec === null) meta.durationSec = enriched.durationSec;
  if (typeof enriched.isLive === 'boolean' && !meta.isLive) meta.isLive = enriched.isLive;
}

async function fetchDataApiBatchViaBackground(
  videoIds: string[]
): Promise<Record<string, EnrichedMetadata>> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage || videoIds.length === 0) {
    return {};
  }
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(
        { type: 'YFC_FETCH_DATA_API_BATCH', videoIds },
        (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok || !resp.results) {
            resolve({});
            return;
          }
          resolve(resp.results as Record<string, EnrichedMetadata>);
        }
      );
    } catch {
      resolve({});
    }
  });
}

async function prepareBatchEnrichment(metas: VideoMeta[]): Promise<void> {
  if (!currentSettings || !currentSettings.enabled || !currentSettings.onboardingDone) return;
  if (showUnfilteredOnceSession) return;

  const surface = detectSurface();
  const mode = getSurfaceMode(surface, currentSettings);
  if (mode !== 'full') return;

  // 1. Hydrate from IndexedDB enrichment cache first
  const uncached: VideoMeta[] = [];
  await Promise.all(
    metas.map(async (meta) => {
      const cached = await getCachedEnrichment(meta.videoId);
      if (cached) {
        mergeEnrichment(meta, cached);
      } else {
        uncached.push(meta);
      }
    })
  );

  if (uncached.length === 0) return;

  // 2. Use YouTube Data API v3 in batch (1 API call per 50 videos) if configured
  if (currentSettings.enrichment.dataApiKey) {
    const ids = uncached.map((m) => m.videoId);
    const apiResults = await fetchDataApiBatchViaBackground(ids);
    const stillMissing: VideoMeta[] = [];

    for (const meta of uncached) {
      const hit = apiResults[meta.videoId];
      if (hit) {
        mergeEnrichment(meta, hit);
        await setCachedEnrichment(hit);
      } else {
        stillMissing.push(meta);
      }
    }

    if (stillMissing.length === 0) return;
    if (!currentSettings.enrichment.watchPageFetch) return;
    // Only fall back to watch-page for items the API didn't return
    await enrichViaWatchPageWithTimeout(stillMissing, currentSettings);
    return;
  }

  // 3. Otherwise use rate-limited WatchPageProvider for ambiguous videos
  if (currentSettings.enrichment.watchPageFetch) {
    await enrichViaWatchPageWithTimeout(uncached, currentSettings);
  }
}

async function enrichViaWatchPageWithTimeout(
  metas: VideoMeta[],
  settings: Settings
): Promise<void> {
  // Only fetch watch page for videos not already confidently classified from title/channel
  const threshold = settings.unclassified.confidenceThreshold;
  const ambiguous = metas.filter((meta) => {
    const initial = classifyVideo(meta, settings);
    return !initial.genreId || initial.confidence < threshold;
  });

  if (ambiguous.length === 0) return;

  // Cap per-batch blocking wait at 6s so loader never stalls indefinitely
  const batchPromise = Promise.all(
    ambiguous.slice(0, 18).map(async (meta) => {
      const enriched = await enrichmentQueue.enqueue(meta.videoId, 1);
      if (enriched) {
        mergeEnrichment(meta, enriched);
        await setCachedEnrichment(enriched);
      }
    })
  );

  await Promise.race([
    batchPromise,
    new Promise<void>((resolve) => setTimeout(resolve, 6000))
  ]);
}

function findFeedContainer(): HTMLElement {
  for (const sel of SELECTORS.feedContainers) {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (el) return el;
  }
  return (document.querySelector('#primary') as HTMLElement | null) || document.body;
}

async function init() {
  currentSettings = await getSettings();

  const evaluator = async (meta: VideoMeta): Promise<Decision> => {
    if (!currentSettings) {
      return { action: 'show', reason: 'allowed' };
    }

    if (showUnfilteredOnceSession) {
      return { action: 'show', reason: 'allowed', detail: 'unfiltered_once' };
    }

    const surface = detectSurface();
    const mode = getSurfaceMode(surface, currentSettings);
    const classification = classifyVideo(meta, currentSettings);

    const decision = await evaluatePipeline(
      meta,
      classification,
      currentSettings,
      surface,
      mode,
      diversitySession,
      getImpressionsCountInWindow,
      isVideoSeen
    );

    if (decision.action === 'show' && decision.reason === 'allowed') {
      recordImpression({
        videoId: meta.videoId,
        timestamp: Date.now(),
        subgenreId: classification.subgenreId,
        channelId: meta.channel?.channelId
      }).catch(() => {});
    }

    return {
      ...decision,
      classification
    };
  };

  observer = new ContentObserver(currentSettings, evaluator, {
    prepareBatch: prepareBatchEnrichment,
    onLoadingChange: (isLoading, pendingCount, hasShownCards) => {
      if (!currentSettings || !currentSettings.enabled || !currentSettings.onboardingDone) {
        hideFeedLoader();
        return;
      }
      const mode = getSurfaceMode(detectSurface(), currentSettings);
      if (mode !== 'full') {
        hideFeedLoader();
        return;
      }
      if (isLoading) {
        removeEmptyFeedBanner();
        showFeedLoader(pendingCount, hasShownCards);
      } else {
        hideFeedLoader();
      }
    },
    onBatchComplete: () => {
      checkFeedState();
    }
  });
  observer.start();

  shortsBlocker = new ShortsBlocker(currentSettings);
  shortsBlocker.start();

  subscribeSettings((newSettings) => {
    currentSettings = newSettings;
    if (observer) {
      observer.updateSettings(newSettings);
    }
    if (shortsBlocker) {
      shortsBlocker.updateSettings(newSettings);
    }
  });

  onSurfaceNavigation((session) => {
    showUnfilteredOnceSession = false;
    enrichmentQueue.clear();
    continuationNudger.resetBatch();
    removeEmptyFeedBanner();
    hideFeedLoader();
    diversitySession = new DiversitySessionState(session.surfaceId, session.sessionId);

    if (observer) {
      observer.resetSession();
    }
    if (shortsBlocker) {
      shortsBlocker.applyShortsBlocking(session.surfaceId);
    }
  });

  console.log('[YFC] Feed Control with background enrichment & loader active.');
}

function checkFeedState() {
  if (typeof document === 'undefined') return;
  if (observer?.isLoading()) return;

  const surface = detectSurface();
  if (surface === 'search' || surface === 'library') return;

  const cards = document.querySelectorAll('[data-yfc-state]');
  if (cards.length === 0) return;

  const visibleCards = document.querySelectorAll(
    '[data-yfc-state="shown"], [data-yfc-state="pending"]'
  );

  if (visibleCards.length === 0 && cards.length >= 3) {
    const feedContainer = findFeedContainer();

    showEmptyFeedBanner(feedContainer, () => {
      showUnfilteredOnceSession = true;
      if (observer) observer.resetSession();
    });
  } else {
    removeEmptyFeedBanner();
  }

  continuationNudger.checkAndNudge();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}
