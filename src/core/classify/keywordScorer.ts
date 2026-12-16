import { VideoMeta, Settings, Subgenre } from '../types';

export interface ScoredSubgenre {
  subgenre: Subgenre;
  genreId: string;
  score: number;
  keywordScore: number;
  categoryMatched: boolean;
}

export interface KeywordScoringResult {
  topSubgenre: ScoredSubgenre | null;
  secondSubgenre: ScoredSubgenre | null;
  genreId?: string;
  subgenreId?: string;
  confidence: number;
  allMatches: ScoredSubgenre[];
}

const shortWordRegexCache = new Map<string, RegExp>();

function matchesTerm(haystack: string, term: string): boolean {
  if (!haystack || !term) return false;
  if (term.length <= 4 && /^[a-z0-9]+$/i.test(term)) {
    let re = shortWordRegexCache.get(term);
    if (!re) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      re = new RegExp(`\\b${escaped}\\b`, 'i');
      shortWordRegexCache.set(term, re);
    }
    return re.test(haystack);
  }
  return haystack.includes(term);
}

export function scoreSubgenres(
  meta: VideoMeta,
  settings: Settings
): KeywordScoringResult {
  const titleLower = (meta.title || '').toLowerCase();
  const channelLower = (meta.channel?.name || '').toLowerCase();
  const descLower = (meta.description || '').toLowerCase();
  const tagsLower = (meta.tags || []).map((t) => t.toLowerCase());
  const topicsLower = (meta.topicCategories || []).map((t) => t.toLowerCase());

  const scores: ScoredSubgenre[] = [];

  for (const subgenre of Object.values(settings.subgenres)) {
    const parentGenre = settings.genres[subgenre.genreId];
    if (!parentGenre) continue;

    // Check exclude keywords first: if any exclude keyword appears in title, discard
    let excluded = false;
    for (const ex of subgenre.exclude) {
      const exLower = ex.toLowerCase().trim();
      if (!exLower) continue;
      if (matchesTerm(titleLower, exLower)) {
        excluded = true;
        break;
      }
    }
    if (excluded) {
      continue;
    }

    let keywordScore = 0;

    // Score include terms
    for (const kw of subgenre.include) {
      const term = kw.term.toLowerCase().trim();
      if (!term) continue;

      let termMatched = false;

      // 1. Title match (weight * 3)
      if (matchesTerm(titleLower, term)) {
        keywordScore += kw.weight * 3;
        termMatched = true;
      }

      // 2. Channel match (weight * 2)
      if (matchesTerm(channelLower, term)) {
        keywordScore += kw.weight * 2;
        termMatched = true;
      }

      // 3. YouTube Data API topicCategories match (weight * 2)
      if (!termMatched && topicsLower.some((t) => matchesTerm(t, term))) {
        keywordScore += kw.weight * 2;
        termMatched = true;
      }

      // 4. Description / tags match (weight * 1)
      if (!termMatched) {
        if (
          matchesTerm(descLower, term) ||
          tagsLower.some((t) => matchesTerm(t, term))
        ) {
          keywordScore += kw.weight * 1;
        }
      }
    }

    // Topic category match against parent genre name words (e.g. "music", "gaming", "sports")
    if (topicsLower.length > 0) {
      const genreWords = parentGenre.name
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 4 && w !== 'and' && w !== 'self');
      if (genreWords.some((gw) => topicsLower.some((t) => matchesTerm(t, gw)))) {
        keywordScore += 2;
      }
    }

    // Category hint bonus: if YouTube category matches parent genre
    const categoryMatched = Boolean(
      meta.ytCategoryId &&
        parentGenre.ytCategoryIds &&
        parentGenre.ytCategoryIds.includes(meta.ytCategoryId)
    );
    const categoryBonus = categoryMatched ? 4 : 0;
    const subScore = keywordScore + categoryBonus;

    if (subScore > 0) {
      scores.push({
        subgenre,
        genreId: subgenre.genreId,
        score: subScore,
        keywordScore,
        categoryMatched
      });
    }
  }

  // Sort descending by score; break ties by keywordScore, then enabled/non-blocked status, then order
  scores.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.keywordScore !== a.keywordScore) return b.keywordScore - a.keywordScore;

    const aGenre = settings.genres[a.genreId];
    const bGenre = settings.genres[b.genreId];
    const aActive = Boolean(aGenre?.enabled && !aGenre.blocked && a.subgenre.enabled && !a.subgenre.blocked);
    const bActive = Boolean(bGenre?.enabled && !bGenre.blocked && b.subgenre.enabled && !b.subgenre.blocked);
    if (aActive !== bActive) return bActive ? 1 : -1;

    const genreOrderDiff = (aGenre?.order ?? 999) - (bGenre?.order ?? 999);
    if (genreOrderDiff !== 0) return genreOrderDiff;
    return a.subgenre.order - b.subgenre.order;
  });

  const top = scores[0] || null;
  const second = scores[1] || null;

  const minScore = 2;
  if (!top || top.score < minScore) {
    return {
      topSubgenre: null,
      secondSubgenre: null,
      confidence: 0,
      allMatches: []
    };
  }

  // Compare against strongest competing DIFFERENT genre (ignore sibling subgenres in same genre,
  // and when top has keyword matches, ignore pure category-only scores on sibling YT-category genres)
  const competingOtherGenre = scores.find(
    (s) =>
      s.genreId !== top.genreId &&
      (top.keywordScore === 0 || s.keywordScore > 0)
  );

  let confidence: number;
  if (top.keywordScore === 0 && top.categoryMatched) {
    // Official YouTube category match without conflicting keywords in other genres
    confidence = 0.65;
  } else {
    const topScore = top.score;
    const competingScore = competingOtherGenre ? competingOtherGenre.score : 0;
    const rawConfidence = topScore / (topScore + competingScore + 1);
    confidence = Math.min(1, Math.max(0, rawConfidence));
  }

  return {
    topSubgenre: top,
    secondSubgenre: second,
    genreId: top.genreId,
    subgenreId: top.subgenre.id,
    confidence: Number(confidence.toFixed(2)),
    allMatches: scores
  };
}
