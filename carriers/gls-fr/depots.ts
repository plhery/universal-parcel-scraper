import type { EventPoint } from '../../core/result/index.js';

/**
 * GLS France's depots by the code its scans carry, with the town and the coordinates their own records give (the
 * `agency` endpoint of the tracking page). A code says no town by itself: FR0094 stands in Essonne, not in the
 * department 94. A depot that is not listed is left unnamed.
 */
export const DEPOTS: Readonly<Record<string, EventPoint & { town: string }>> = {
  FR0021: { town: 'Beaune', latitude: 47.0195, longitude: 4.8718 },
  FR0051: { town: 'Tinqueux', latitude: 49.2567, longitude: 3.9802 },
  FR0057: { town: 'Flévy', latitude: 49.2377, longitude: 6.2333 },
  FR0068: { town: 'Rixheim', latitude: 47.7586, longitude: 7.408 },
  FR0069: { town: 'Saint-Genis-Laval', latitude: 45.6904, longitude: 4.8122 },
  FR0084: { town: 'Roquemaure', latitude: 44.019, longitude: 4.7438 },
  FR0094: { town: 'Fleury-Mérogis', latitude: 48.643, longitude: 2.3892 },
  FR0591: { town: 'Le Coudray-Montceaux', latitude: 48.5676, longitude: 2.4667 },
  FR0A05: { town: 'Gap', latitude: 44.5645, longitude: 6.1035 },
};
