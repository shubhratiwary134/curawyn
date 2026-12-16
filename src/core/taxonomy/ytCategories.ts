export interface YtCategoryMapping {
  id: number;
  name: string;
}

export const YT_CATEGORIES: Record<number, YtCategoryMapping> = {
  1: { id: 1, name: 'Film & Animation' },
  2: { id: 2, name: 'Autos & Vehicles' },
  10: { id: 10, name: 'Music' },
  15: { id: 15, name: 'Pets & Animals' },
  17: { id: 17, name: 'Sports' },
  18: { id: 18, name: 'Short Movies' },
  19: { id: 19, name: 'Travel & Events' },
  20: { id: 20, name: 'Gaming' },
  21: { id: 21, name: 'Videoblogging' },
  22: { id: 22, name: 'People & Blogs' },
  23: { id: 23, name: 'Comedy' },
  24: { id: 24, name: 'Entertainment' },
  25: { id: 25, name: 'News & Politics' },
  26: { id: 26, name: 'Howto & Style' },
  27: { id: 27, name: 'Education' },
  28: { id: 28, name: 'Science & Technology' },
  29: { id: 29, name: 'Nonprofits & Activism' },
  30: { id: 30, name: 'Movies' },
  31: { id: 31, name: 'Anime/Animation' },
  32: { id: 32, name: 'Action/Adventure' },
  33: { id: 33, name: 'Classics' },
  34: { id: 34, name: 'Comedy (Movies/Shows)' },
  35: { id: 35, name: 'Documentary' },
  36: { id: 36, name: 'Drama' },
  37: { id: 37, name: 'Family' },
  38: { id: 38, name: 'Foreign' },
  39: { id: 39, name: 'Horror' },
  40: { id: 40, name: 'Sci-Fi/Fantasy' },
  41: { id: 41, name: 'Thriller' },
  42: { id: 42, name: 'Shorts' },
  43: { id: 43, name: 'Shows' },
  44: { id: 44, name: 'Trailers' }
};

export const YT_CATEGORY_LIST: YtCategoryMapping[] = Object.values(YT_CATEGORIES).sort(
  (a, b) => a.id - b.id
);
