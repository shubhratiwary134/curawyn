import { getSettings, patchSettings } from '../platform/settingsStore';
import { extractVideoId } from '../content/extractCard';
import { DataApiProvider } from '../enrichment/dataApiProvider';

const MENU_BLOCK_VIDEO = 'yfc_block_video';
const MENU_BLOCK_CHANNEL = 'yfc_block_channel';

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
});

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_BLOCK_VIDEO,
      title: 'Block this video (YouTube Feed Control)',
      contexts: ['link'],
      targetUrlPatterns: ['*://*.youtube.com/watch*', '*://*.youtube.com/shorts*']
    });

    chrome.contextMenus.create({
      id: MENU_BLOCK_CHANNEL,
      title: 'Block this channel (YouTube Feed Control)',
      contexts: ['link'],
      targetUrlPatterns: [
        '*://*.youtube.com/@*',
        '*://*.youtube.com/channel/*',
        '*://*.youtube.com/c/*',
        '*://*.youtube.com/user/*'
      ]
    });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, _tab) => {
  const linkUrl = info.linkUrl;
  if (!linkUrl) return;

  if (info.menuItemId === MENU_BLOCK_VIDEO) {
    const videoId = extractVideoId(linkUrl);
    if (videoId) {
      await patchSettings((prev) => ({
        ...prev,
        blacklist: {
          ...prev.blacklist,
          videos: {
            ...prev.blacklist.videos,
            [videoId]: {
              title: linkUrl,
              addedAt: Date.now()
            }
          }
        }
      }));
      console.log(`[YFC] Blacklisted video via context menu: ${videoId}`);
    }
  } else if (info.menuItemId === MENU_BLOCK_CHANNEL) {
    try {
      const url = new URL(linkUrl);
      let channelId = '';
      let handle: string | undefined;

      if (url.pathname.startsWith('/@')) {
        handle = url.pathname.slice(2).split('/')[0];
        channelId = handle;
      } else if (url.pathname.includes('/channel/')) {
        channelId = url.pathname.split('/channel/')[1].split('/')[0];
      } else if (url.pathname.includes('/c/')) {
        handle = url.pathname.split('/c/')[1].split('/')[0];
        channelId = handle;
      }

      if (channelId) {
        await patchSettings((prev) => ({
          ...prev,
          blacklist: {
            ...prev.blacklist,
            channels: {
              ...prev.blacklist.channels,
              [channelId]: {
                channelId,
                handle,
                name: handle || channelId,
                addedAt: Date.now()
              }
            }
          }
        }));
        console.log(`[YFC] Blacklisted channel via context menu: ${channelId}`);
      }
    } catch (_e) {
      // Ignore URL parse error
    }
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'YFC_FETCH_DATA_API_BATCH') {
    const videoIds = Array.isArray(message.videoIds)
      ? (message.videoIds as string[]).filter((id) => typeof id === 'string' && id.length > 0)
      : [];

    (async () => {
      try {
        const settings = await getSettings();
        const apiKey = settings.enrichment.dataApiKey;
        if (!apiKey || videoIds.length === 0) {
          sendResponse({ ok: true, results: {}, reason: 'no_api_key_or_ids' });
          return;
        }

        const provider = new DataApiProvider(apiKey);
        const hasPerm = await provider.hasHostPermission();
        if (!hasPerm) {
          sendResponse({ ok: false, results: {}, reason: 'missing_host_permission' });
          return;
        }

        const results = await provider.fetchBatchMetadata(videoIds);
        sendResponse({ ok: true, results });
      } catch (err) {
        sendResponse({
          ok: false,
          results: {},
          reason: err instanceof Error ? err.message : String(err)
        });
      }
    })();

    return true;
  }

  if (message.type === 'YFC_TEST_DATA_API') {
    (async () => {
      try {
        const settings = await getSettings();
        const apiKey = typeof message.apiKey === 'string' ? message.apiKey : settings.enrichment.dataApiKey;
        if (!apiKey) {
          sendResponse({ ok: false, error: 'No API key configured.' });
          return;
        }
        const provider = new DataApiProvider(apiKey);
        const hasPerm = await provider.hasHostPermission();
        if (!hasPerm) {
          sendResponse({
            ok: false,
            error: 'Missing host permission for https://www.googleapis.com/*. Click "Request Host Permission" first.'
          });
          return;
        }
        const res = await provider.testApiKey();
        sendResponse(res);
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();

    return true;
  }

  return false;
});
