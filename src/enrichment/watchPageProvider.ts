import { EnrichedMetadata, MetadataProvider } from './types';

/**
 * Extracts a balanced JSON object starting at `startIdx` (pointing at `{`).
 */
function extractBalancedJson(source: string, startIdx: number): string | null {
  if (source[startIdx] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return source.slice(startIdx, i + 1);
        }
      }
    }
  }
  return null;
}

/**
 * Extracts and parses ytInitialPlayerResponse JSON from a watch page HTML string.
 */
export function parseWatchPageHtml(html: string, videoId: string): EnrichedMetadata | null {
  try {
    let jsonStr: string | null = null;

    const markerMatch = html.match(/(?:var\s+)?ytInitialPlayerResponse\s*=\s*\{/);
    if (markerMatch && markerMatch.index !== undefined) {
      const braceIdx = html.indexOf('{', markerMatch.index);
      if (braceIdx !== -1) {
        jsonStr = extractBalancedJson(html, braceIdx);
      }
    }

    if (!jsonStr) {
      return null;
    }

    const data = JSON.parse(jsonStr) as Record<string, unknown>;
    const videoDetails = (data.videoDetails as Record<string, unknown>) || {};
    const microformat = (data.microformat as Record<string, unknown>) || {};
    const playerMicroformat =
      (microformat.playerMicroformatRenderer as Record<string, unknown>) || {};

    const description =
      typeof videoDetails.shortDescription === 'string'
        ? videoDetails.shortDescription
        : undefined;

    const tags = Array.isArray(videoDetails.keywords)
      ? (videoDetails.keywords as string[])
      : undefined;

    let durationSec: number | null = null;
    if (typeof videoDetails.lengthSeconds === 'string') {
      durationSec = parseInt(videoDetails.lengthSeconds, 10) || null;
    }

    const isLive = Boolean(videoDetails.isLiveContent);

    let ytCategoryId: number | undefined;
    if (typeof playerMicroformat.category === 'string') {
      ytCategoryId = parseCategoryNameToId(playerMicroformat.category);
    }

    return {
      videoId,
      description,
      tags,
      durationSec,
      isLive,
      ytCategoryId,
      source: 'watch-page'
    };
  } catch (err) {
    console.warn('[YFC] Failed to parse watch page HTML:', err);
    return null;
  }
}

export function parseCategoryNameToId(catName: string): number | undefined {
  const norm = catName.toLowerCase().trim();
  if (norm.includes('film') || norm.includes('animation')) return 1;
  if (norm.includes('auto') || norm.includes('vehicle')) return 2;
  if (norm.includes('music')) return 10;
  if (norm.includes('pet') || norm.includes('animal')) return 15;
  if (norm.includes('sport')) return 17;
  if (norm.includes('short movie')) return 18;
  if (norm.includes('travel') || norm.includes('event')) return 19;
  if (norm.includes('gaming') || norm.includes('game')) return 20;
  if (norm.includes('videoblog')) return 21;
  if (norm.includes('people') || norm.includes('blog')) return 22;
  if (norm.includes('comedy')) return 23;
  if (norm.includes('entertainment')) return 24;
  if (norm.includes('news') || norm.includes('politics')) return 25;
  if (norm.includes('howto') || norm.includes('how-to') || norm.includes('style')) return 26;
  if (norm.includes('education')) return 27;
  if (norm.includes('science') || norm.includes('technology')) return 28;
  if (norm.includes('nonprofit') || norm.includes('activism')) return 29;
  if (norm.includes('movie')) return 30;
  if (norm.includes('anime')) return 31;
  if (norm.includes('documentary')) return 35;
  if (norm.includes('show')) return 43;
  if (norm.includes('trailer')) return 44;
  return undefined;
}

export class WatchPageProvider implements MetadataProvider {
  public name = 'watch-page';

  public async fetchMetadata(videoId: string): Promise<EnrichedMetadata | null> {
    try {
      const resp = await fetch(`/watch?v=${encodeURIComponent(videoId)}`, {
        credentials: 'same-origin',
        headers: {
          Accept: 'text/html'
        }
      });

      if (!resp.ok) {
        if (resp.status === 429) {
          throw new Error('HTTP_429_RATE_LIMITED');
        }
        return null;
      }

      const html = await resp.text();
      return parseWatchPageHtml(html, videoId);
    } catch (err) {
      if (err instanceof Error && err.message === 'HTTP_429_RATE_LIMITED') {
        throw err;
      }
      return null;
    }
  }
}
