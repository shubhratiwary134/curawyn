import { EnrichedMetadata, MetadataProvider } from './types';

export function parseIsoDuration(durationStr: string): number | null {
  if (!durationStr) return null;
  const match = durationStr.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return null;
  const hours = parseInt(match[1] || '0', 10);
  const minutes = parseInt(match[2] || '0', 10);
  const seconds = parseInt(match[3] || '0', 10);
  return hours * 3600 + minutes * 60 + seconds;
}

/**
 * Converts Wikipedia topic URLs from YouTube Data API `topicDetails.topicCategories`
 * (e.g. "https://en.wikipedia.org/wiki/Hip_hop_music") into normalized lowercase phrases.
 */
export function parseTopicCategoryUrls(urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  const topics: string[] = [];
  for (const raw of urls) {
    if (typeof raw !== 'string') continue;
    const idx = raw.lastIndexOf('/wiki/');
    const slug = idx !== -1 ? raw.slice(idx + 6) : raw;
    try {
      const decoded = decodeURIComponent(slug).replace(/_/g, ' ').trim().toLowerCase();
      if (decoded) topics.push(decoded);
    } catch {
      const fallback = slug.replace(/_/g, ' ').trim().toLowerCase();
      if (fallback) topics.push(fallback);
    }
  }
  return topics;
}

export class DataApiProvider implements MetadataProvider {
  public name = 'data-api';
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  public async hasHostPermission(): Promise<boolean> {
    if (typeof chrome === 'undefined' || !chrome.permissions) {
      return false;
    }
    return new Promise((resolve) => {
      chrome.permissions.contains(
        {
          origins: ['https://www.googleapis.com/*']
        },
        (granted) => {
          resolve(Boolean(granted));
        }
      );
    });
  }

  public async requestHostPermission(): Promise<boolean> {
    if (typeof chrome === 'undefined' || !chrome.permissions) {
      return false;
    }
    return new Promise((resolve) => {
      chrome.permissions.request(
        {
          origins: ['https://www.googleapis.com/*']
        },
        (granted) => {
          resolve(Boolean(granted));
        }
      );
    });
  }

  public async fetchMetadata(videoId: string): Promise<EnrichedMetadata | null> {
    const list = await this.fetchBatchMetadata([videoId]);
    return list[videoId] || null;
  }

  public async fetchBatchMetadata(
    videoIds: string[]
  ): Promise<Record<string, EnrichedMetadata>> {
    if (!this.apiKey || videoIds.length === 0) return {};

    const results: Record<string, EnrichedMetadata> = {};
    // YouTube Data API v3 allows up to 50 comma-separated IDs per call
    for (let offset = 0; offset < videoIds.length; offset += 50) {
      const chunk = videoIds.slice(offset, offset + 50);
      const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,topicDetails&id=${encodeURIComponent(
        chunk.join(',')
      )}&key=${encodeURIComponent(this.apiKey)}`;

      try {
        const resp = await fetch(url);
        if (!resp.ok) {
          if (resp.status === 429) {
            throw new Error('HTTP_429_RATE_LIMITED');
          }
          const errText = await resp.text().catch(() => '');
          console.warn(`[YFC] Data API v3 request failed (${resp.status}):`, errText.slice(0, 200));
          continue;
        }

        const json = await resp.json();

        if (Array.isArray(json.items)) {
          for (const item of json.items) {
            const id = item.id;
            const snippet = item.snippet || {};
            const contentDetails = item.contentDetails || {};
            const topicDetails = item.topicDetails || {};

            results[id] = {
              videoId: id,
              description: snippet.description || '',
              tags: Array.isArray(snippet.tags) ? snippet.tags : [],
              topicCategories: parseTopicCategoryUrls(topicDetails.topicCategories),
              ytCategoryId: snippet.categoryId ? parseInt(snippet.categoryId, 10) : undefined,
              durationSec: parseIsoDuration(contentDetails.duration),
              isLive: snippet.liveBroadcastContent === 'live',
              source: 'api'
            };
          }
        }
      } catch (err) {
        if (err instanceof Error && err.message === 'HTTP_429_RATE_LIMITED') {
          throw err;
        }
        console.warn('[YFC] Data API v3 fetch error:', err);
      }
    }

    return results;
  }

  public async testApiKey(sampleVideoId = 'dQw4w9WgXcQ'): Promise<{
    ok: boolean;
    error?: string;
    sample?: EnrichedMetadata;
  }> {
    if (!this.apiKey) {
      return { ok: false, error: 'No API key configured.' };
    }

    const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,topicDetails&id=${encodeURIComponent(
      sampleVideoId
    )}&key=${encodeURIComponent(this.apiKey)}`;

    try {
      const resp = await fetch(url);
      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 180)}` };
      }
      const json = await resp.json();
      const item = Array.isArray(json.items) ? json.items[0] : null;
      if (!item) {
        return { ok: false, error: 'API responded OK, but returned 0 items.' };
      }
      const snippet = item.snippet || {};
      const contentDetails = item.contentDetails || {};
      const topicDetails = item.topicDetails || {};
      return {
        ok: true,
        sample: {
          videoId: item.id,
          description: snippet.description || '',
          tags: Array.isArray(snippet.tags) ? snippet.tags : [],
          topicCategories: parseTopicCategoryUrls(topicDetails.topicCategories),
          ytCategoryId: snippet.categoryId ? parseInt(snippet.categoryId, 10) : undefined,
          durationSec: parseIsoDuration(contentDetails.duration),
          isLive: snippet.liveBroadcastContent === 'live',
          source: 'api'
        }
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
