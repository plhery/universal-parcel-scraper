import { parseIcmsTracking, type IcmsCarrier } from '../garuda-indonesia-cargo/parser.js';

export const pal = { id: 'philippine-airlines-cargo', name: 'PAL Cargo', prefix: '079' } satisfies IcmsCarrier;

export function parseTracking(data: unknown, serial: string) {
  return parseIcmsTracking(data, serial, pal);
}
