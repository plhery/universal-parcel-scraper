/** The opening hours of a relay or locker, as Mondial Relay's website lists them. */
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { isRecord } from '../../core/types.js';

/**
 * `Horaires` holds a day each, `JourSemaine` 0 being Sunday, with its first and second opening ("08:30:00"). A day
 * without hours is closed, and one not listed unknown. It is the ordinary week: it tells no public holiday.
 */
export function relayHours(detail: unknown, readAt: Date): PickupHours | null {
  if (!isRecord(detail) || !Array.isArray(detail.Horaires) || !isRecord(detail.Adresse)) return null;
  const listed = detail.Horaires.filter(isRecord);
  const week = [1, 2, 3, 4, 5, 6, 0].map((day): DayHours | null => {
    const entries = listed.filter((entry) => entry.JourSemaine === day);
    if (entries.length !== 1) return null;
    const [entry] = entries;
    return dayHours([[entry!.HeureOuvertureAM, entry!.HeureFermetureAM], [entry!.HeureOuverturePM, entry!.HeureFermeturePM]]
      .filter(([from, until]) => from != null || until != null) as [unknown, unknown][]);
  });
  // Seven days closed are a relay without hours, not one that never opens.
  if (!week.some((day) => day?.length)) return null;
  return pickupHours({ time_zone: pointTimeZone(detail.Adresse.CodePays, detail.Adresse.CodePostal), read_at: readAt.toISOString(), week });
}
