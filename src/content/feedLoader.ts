import { SELECTORS } from './selectors';

const LOADER_ID = 'yfc-feed-loader';

function findFeedHost(): HTMLElement {
  for (const sel of SELECTORS.feedContainers) {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (el) return el;
  }
  return (
    (document.querySelector('ytd-rich-grid-renderer') as HTMLElement | null) ||
    (document.querySelector('#primary') as HTMLElement | null) ||
    document.body ||
    document.documentElement
  );
}

export function showFeedLoader(
  pendingCount: number,
  isIncremental = false
): void {
  if (typeof document === 'undefined') return;

  let loader = document.getElementById(LOADER_ID);
  const subtitleText =
    pendingCount > 0
      ? `Evaluating ${pendingCount} video${pendingCount === 1 ? '' : 's'} against your genres & filters...`
      : 'Filtering feed in the background...';

  if (loader) {
    const sub = loader.querySelector('.yfc-loader-sub');
    if (sub) sub.textContent = subtitleText;
    return;
  }

  loader = document.createElement('div');
  loader.id = LOADER_ID;
  loader.setAttribute('data-yfc-mode', isIncremental ? 'incremental' : 'initial');

  if (isIncremental) {
    loader.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 2147483640;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 16px;
      background: rgba(24, 24, 24, 0.95);
      border: 1px solid #383838;
      border-radius: 24px;
      color: #f1f1f1;
      font-family: Roboto, -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 13px;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.5);
      pointer-events: none;
    `;
    loader.innerHTML = `
      <span style="display:inline-block;width:16px;height:16px;border:2px solid #444;border-top-color:#3ea6ff;border-radius:50%;animation:yfc-spin 0.8s linear infinite;"></span>
      <span class="yfc-loader-sub">${subtitleText}</span>
    `;
    (document.body || document.documentElement).appendChild(loader);
    return;
  }

  loader.style.cssText = `
    width: 100%;
    max-width: 520px;
    margin: 48px auto;
    padding: 28px 24px;
    background-color: #181818;
    border: 1px solid #2e2e2e;
    border-radius: 12px;
    color: #f1f1f1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    text-align: center;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
    font-family: Roboto, -apple-system, BlinkMacSystemFont, sans-serif;
    grid-column: 1 / -1;
  `;

  loader.innerHTML = `
    <div style="width:36px;height:36px;border:3px solid #333;border-top-color:#3ea6ff;border-radius:50%;animation:yfc-spin 0.8s linear infinite;"></div>
    <div style="font-size:16px;font-weight:600;color:#fff;">Curating your YouTube feed</div>
    <div class="yfc-loader-sub" style="font-size:13px;color:#aaa;">${subtitleText}</div>
  `;

  const host = findFeedHost();
  host.prepend(loader);
}

export function hideFeedLoader(): void {
  if (typeof document === 'undefined') return;
  const loader = document.getElementById(LOADER_ID);
  if (loader) {
    loader.remove();
  }
}
