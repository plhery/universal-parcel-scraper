/** The stage of a ship's call at a port. The container still has to leave the port, so an arrival is not its delivery. */
export function voyageStage(call: string): 'in_transit' | undefined {
  return ['Departure', 'Arrival', 'Berthing'].includes(call) ? 'in_transit' : undefined;
}
