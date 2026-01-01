export interface AidStation {
  km: number;
  name: string;
  elevation: number;
  type: 'water-only' | 'full-aid';
  isCustom: boolean;
  cutoffTime?: string;
  services?: string[];
  dropBag?: boolean;
}

export interface CourseSegment {
  startKm: number;
  endKm: number;
  startElevation: number;
  endElevation: number;
  gradient: number;
  distance: number;
}

export interface Screenshot {
  name: string;
  path: string;
  description: string;
}

export interface ITRAData {
  points?: number;
  mountainLevel?: number;
  finisherIndex?: number;
}

export interface ScrapedCourse {
  slug: string;
  name: string;
  year?: number;
  location?: string;
  country?: string;
  distanceKm: number;
  elevationGainM: number;
  elevationLossM?: number;
  segments: CourseSegment[];
  aidStations: AidStation[];
  elevationSparkline?: number[];
  gpxUrl?: string;
  gpxFilename?: string;
  hasGpx: boolean;
  raceStartTime?: string;
  cutoffTime?: string;
  source: 'official' | 'community' | 'user';
  sourceUrl: string;
  scrapedAt: string;
  description?: string;
  difficulty?: string;
  itra?: ITRAData;
  screenshots: Screenshot[];
  tags: string[];
}

export interface ScrapeResult {
  success: boolean;
  course?: ScrapedCourse;
  errors: string[];
  warnings: string[];
}
