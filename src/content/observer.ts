import { SELECTORS } from './selectors';
import { extractCardMeta } from './extractCard';
import { applyDecision } from './applyDecision';
import { Decision, Settings, VideoMeta } from '../core/types';
import { detectSurface, getSurfaceMode } from './surfaces';
import { evaluateExtractionHealth } from './health';

export type CardEvaluator = (
  meta: VideoMeta,
  cardEl: HTMLElement,
  settings: Settings
) => Promise<Decision> | Decision;

export interface ContentObserverOptions {
  prepareBatch?: (metas: VideoMeta[]) => Promise<void>;
  onLoadingChange?: (isLoading: boolean, pendingCount: number, hasShownCards: boolean) => void;
  onBatchComplete?: () => void;
}

export const defaultStubEvaluator: CardEvaluator = () => ({
  action: 'show',
  reason: 'allowed'
});

const OUTER_CARD_ANCESTORS =
  'ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer';

export class ContentObserver {
  private observer: MutationObserver | null = null;
  private processedNodes = new WeakSet<HTMLElement>();
  private activeCards = new Set<HTMLElement>();
  private rafId: number | ReturnType<typeof setTimeout> | null = null;
  private settings: Settings;
  private evaluator: CardEvaluator;
  private options: ContentObserverOptions;
  private antiFlickerStyle: HTMLStyleElement | null = null;
  private activeBatches = 0;
  private pendingCardCount = 0;
  private sessionToken = 0;

  constructor(
    settings: Settings,
    evaluator: CardEvaluator = defaultStubEvaluator,
    options: ContentObserverOptions = {}
  ) {
    this.settings = settings;
    this.evaluator = evaluator;
    this.options = options;
  }

  public isLoading(): boolean {
    return this.activeBatches > 0;
  }

  public updateSettings(newSettings: Settings): void {
    this.settings = newSettings;
    this.updateAntiFlicker();
    this.reEvaluateAll();
  }

  public setEvaluator(evaluator: CardEvaluator): void {
    this.evaluator = evaluator;
    this.reEvaluateAll();
  }

  public start(): void {
    this.updateAntiFlicker();

    if (!this.observer && typeof MutationObserver !== 'undefined') {
      this.observer = new MutationObserver((mutations) => {
        let hasNewNodes = false;
        for (const mut of mutations) {
          for (let i = 0; i < mut.addedNodes.length; i++) {
            const node = mut.addedNodes[i];
            if (node instanceof HTMLElement && !node.id?.startsWith('yfc-')) {
              hasNewNodes = true;
              break;
            }
          }
          if (hasNewNodes) break;
        }
        if (hasNewNodes) {
          this.scheduleBatch();
        }
      });

      this.observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true
      });
    }

    this.scheduleBatch();
  }

  public stop(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame !== 'undefined' && typeof this.rafId === 'number') {
        cancelAnimationFrame(this.rafId);
      } else if (typeof clearTimeout !== 'undefined') {
        clearTimeout(this.rafId);
      }
      this.rafId = null;
    }
    this.activeBatches = 0;
    this.pendingCardCount = 0;
    this.options.onLoadingChange?.(false, 0, this.hasShownCards());
  }

  public resetSession(): void {
    this.sessionToken++;
    this.stop();
    this.activeCards.clear();
    this.processedNodes = new WeakSet<HTMLElement>();
    this.start();
  }

  public getActiveCards(): HTMLElement[] {
    return Array.from(this.activeCards);
  }

  private hasShownCards(): boolean {
    if (typeof document === 'undefined') return false;
    return document.querySelector('[data-yfc-state="shown"]') !== null;
  }

  private shouldHidePending(): boolean {
    const surface = detectSurface();
    const mode = getSurfaceMode(surface, this.settings);
    return mode !== 'bypass' && this.settings.enabled && this.settings.onboardingDone;
  }

  private updateAntiFlicker(): void {
    if (!this.shouldHidePending()) {
      if (this.antiFlickerStyle) {
        this.antiFlickerStyle.remove();
        this.antiFlickerStyle = null;
      }
      return;
    }

    if (!this.antiFlickerStyle && typeof document !== 'undefined') {
      this.antiFlickerStyle = document.createElement('style');
      this.antiFlickerStyle.id = 'yfc-anti-flicker';
      this.antiFlickerStyle.textContent = `
        ytd-rich-item-renderer:not([data-yfc-state]),
        ytd-video-renderer:not([data-yfc-state]),
        ytd-compact-video-renderer:not([data-yfc-state]),
        ytd-grid-video-renderer:not([data-yfc-state]),
        yt-lockup-view-model:not([data-yfc-state]),
        [data-yfc-state="pending"] {
          display: none !important;
        }
      `;
      (document.head || document.documentElement).appendChild(this.antiFlickerStyle);
    }
  }

  private scheduleBatch(): void {
    if (this.rafId !== null) return;

    const requestRaf =
      typeof requestAnimationFrame !== 'undefined'
        ? requestAnimationFrame
        : (cb: () => void) => setTimeout(cb, 16);

    this.rafId = requestRaf(() => {
      this.rafId = null;
      this.processBatch();
    });
  }

  private processBatch(): void {
    const surface = detectSurface();
    const mode = getSurfaceMode(surface, this.settings);

    if (mode === 'bypass') {
      this.showBypassedNodes();
      return;
    }

    const selector = SELECTORS.cards.join(', ');
    const candidates = document.querySelectorAll(selector);

    let parsedCount = 0;
    const cardsToProcess: { cardEl: HTMLElement; meta: VideoMeta }[] = [];

    // Phase 1: Batch DOM reads
    for (let i = 0; i < candidates.length; i++) {
      const cardEl = candidates[i] as HTMLElement;
      if (this.processedNodes.has(cardEl)) continue;

      // Avoid double-evaluating yt-lockup-view-model nested inside an outer card renderer
      if (
        cardEl.tagName.toLowerCase() === 'yt-lockup-view-model' &&
        cardEl.parentElement?.closest(OUTER_CARD_ANCESTORS)
      ) {
        this.processedNodes.add(cardEl);
        continue;
      }

      this.processedNodes.add(cardEl);
      this.activeCards.add(cardEl);

      const meta = extractCardMeta(cardEl);
      if (meta) {
        parsedCount++;
        cardsToProcess.push({ cardEl, meta });
      } else {
        cardEl.setAttribute('data-yfc-state', 'shown');
        cardEl.setAttribute('data-yfc-reason', 'allowed');
      }
    }

    // Health check evaluation: fail-open if broken
    const health = evaluateExtractionHealth(candidates.length, parsedCount, mode);
    if (health.extractionBroken) {
      for (const item of cardsToProcess) {
        applyDecision(
          item.cardEl,
          { action: 'show', reason: 'allowed', detail: 'fail_open' },
          item.meta,
          null,
          this.settings.debug
        );
      }
      return;
    }

    if (cardsToProcess.length === 0) {
      return;
    }

    // Phase 2: Background batch enrichment + evaluation + single-commit reveal
    void this.evaluateAndCommitBatch(cardsToProcess);
  }

  private async evaluateAndCommitBatch(
    cardsToProcess: { cardEl: HTMLElement; meta: VideoMeta }[]
  ): Promise<void> {
    const token = this.sessionToken;
    for (const item of cardsToProcess) {
      item.cardEl.setAttribute('data-yfc-state', 'pending');
    }

    this.activeBatches++;
    this.pendingCardCount += cardsToProcess.length;
    this.options.onLoadingChange?.(true, this.pendingCardCount, this.hasShownCards());

    try {
      if (this.options.prepareBatch && this.shouldHidePending()) {
        await this.options.prepareBatch(cardsToProcess.map((c) => c.meta));
      }

      if (token !== this.sessionToken) return;

      const evaluated = await Promise.all(
        cardsToProcess.map(async (item) => {
          try {
            const decision = await this.evaluator(item.meta, item.cardEl, this.settings);
            return { item, decision };
          } catch (err) {
            console.error('[YFC] Error evaluating card:', err);
            return {
              item,
              decision: {
                action: 'show',
                reason: 'allowed',
                detail: 'evaluator_error'
              } as Decision
            };
          }
        })
      );

      if (token !== this.sessionToken) return;

      // Commit all DOM visibility updates together so filtering never flickers in front of user
      for (const { item, decision } of evaluated) {
        applyDecision(
          item.cardEl,
          decision,
          item.meta,
          decision.classification ?? null,
          this.settings.debug
        );
      }
    } finally {
      this.activeBatches = Math.max(0, this.activeBatches - 1);
      this.pendingCardCount = Math.max(0, this.pendingCardCount - cardsToProcess.length);
      if (this.activeBatches === 0) {
        this.options.onLoadingChange?.(false, 0, this.hasShownCards());
        this.options.onBatchComplete?.();
      }
    }
  }

  private showBypassedNodes(): void {
    const selector = SELECTORS.cards.join(', ');
    const candidates = document.querySelectorAll(selector);
    for (let i = 0; i < candidates.length; i++) {
      const cardEl = candidates[i] as HTMLElement;
      if (!this.processedNodes.has(cardEl)) {
        this.processedNodes.add(cardEl);
        this.activeCards.add(cardEl);
        cardEl.setAttribute('data-yfc-state', 'shown');
        cardEl.setAttribute('data-yfc-reason', 'allowed');
      }
    }
  }

  private async reEvaluateAll(): Promise<void> {
    const cards = Array.from(this.activeCards);
    const items: { cardEl: HTMLElement; meta: VideoMeta }[] = [];
    for (const cardEl of cards) {
      const meta = extractCardMeta(cardEl);
      if (meta) {
        items.push({ cardEl, meta });
      }
    }
    if (items.length > 0) {
      await this.evaluateAndCommitBatch(items);
    }
  }
}
