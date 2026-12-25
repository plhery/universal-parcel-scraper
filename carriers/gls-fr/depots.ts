import type { EventPoint } from '../../core/result/index.js';

/**
 * GLS France's depots by the code its scans carry, with the town and the coordinates their own records give (the
 * `agency` endpoint of the tracking page). A code says no town by itself: FR0094 stands in Essonne, not in the
 * department 94. FR0076 has its town's coordinates, as its record's lie 18 km away. A depot that is not listed is
 * left unnamed.
 */
export const DEPOTS: Readonly<Record<string, EventPoint & { town: string }>> = {
  FR0006: { town: 'Colomars', latitude: 43.7117, longitude: 7.2056 },
  FR0010: { town: 'Saint-Thibault', latitude: 48.2223, longitude: 4.1306 },
  FR0013: { town: 'Gignac-la-Nerthe', latitude: 43.4224, longitude: 5.2522 },
  FR0021: { town: 'Beaune', latitude: 47.0195, longitude: 4.8718 },
  FR0031: { town: 'Toulouse', latitude: 43.6462, longitude: 1.4183 },
  FR0033: { town: 'Artigues-près-Bordeaux', latitude: 44.8466, longitude: -0.5005 },
  FR0034: { town: 'Saint-Jean-de-Védas', latitude: 43.5595, longitude: 3.8429 },
  FR0035: { town: 'Saint-Jacques-de-la-Lande', latitude: 48.1287, longitude: -1.7046 },
  FR0037: { town: 'Rochecorbon', latitude: 47.4201, longitude: 0.7325 },
  FR0038: { town: 'Moirans', latitude: 45.3225, longitude: 5.5923 },
  FR0044: { town: 'La Chapelle-sur-Erdre', latitude: 47.2853, longitude: -1.5457 },
  FR0051: { town: 'Tinqueux', latitude: 49.2567, longitude: 3.9802 },
  FR0057: { town: 'Flévy', latitude: 49.2377, longitude: 6.2333 },
  FR0059: { town: 'Carvin', latitude: 50.4727, longitude: 2.955 },
  FR0060: { town: 'Lacroix-Saint-Ouen', latitude: 49.3554, longitude: 2.7717 },
  FR0066: { town: 'Perpignan', latitude: 42.6927, longitude: 2.8597 },
  FR0067: { town: 'Hœrdt', latitude: 48.6738, longitude: 7.7891 },
  FR0068: { town: 'Rixheim', latitude: 47.7586, longitude: 7.408 },
  FR0069: { town: 'Saint-Genis-Laval', latitude: 45.6904, longitude: 4.8122 },
  FR0075: { town: 'Vitry-sur-Seine', latitude: 48.7988, longitude: 2.4074 },
  FR0076: { town: 'Le Grand-Quevilly', latitude: 49.401, longitude: 1.046 },
  FR0077: { town: 'Combs-la-Ville', latitude: 48.6453, longitude: 2.5587 },
  FR0078: { town: 'Trappes', latitude: 48.7608, longitude: 1.9766 },
  FR0084: { town: 'Roquemaure', latitude: 44.019, longitude: 4.7438 },
  FR0093: { town: 'Aulnay-sous-Bois', latitude: 48.9605, longitude: 2.4654 },
  FR0094: { town: 'Fleury-Mérogis', latitude: 48.643, longitude: 2.3892 },
  FR0095: { town: 'Gennevilliers', latitude: 48.9372, longitude: 2.2657 },
  FR0098: { town: 'Les Arcs', latitude: 43.4538, longitude: 6.4927 },
  FR0591: { town: 'Le Coudray-Montceaux', latitude: 48.5676, longitude: 2.4667 },
  FR0A05: { town: 'Gap', latitude: 44.5645, longitude: 6.1035 },
};
