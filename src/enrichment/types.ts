export interface EnrichedMetadata {
  videoId: string;
  description?: string;
  tags?: string[];
  topicCategories?: string[];
  ytCategoryId?: number;
  durationSec?: number | null;
  isLive?: boolean;
  source?: 'api' | 'watch-page';
}

export interface MetadataProvider {
  name: string;
  fetchMetadata(videoId: string): Promise<EnrichedMetadata | null>;
}
