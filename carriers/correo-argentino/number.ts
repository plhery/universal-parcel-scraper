const FORMS = 'https://www.correoargentino.com.ar/formularios/';

/**
 * Correo Argentino's form for an item code: the catalog's link opens the form for shops' references,
 * which knows no item code. Undefined for such a reference.
 */
export function correoArgentinoItemUrl(number: string): string | undefined {
  const country = /^[A-Z]{2}\d{9}([A-Z]{2})$/.exec(number)?.[1];
  if (!country) return undefined;
  // The national form takes the service letters from a list its address cannot set, so it opens empty.
  return country === 'AR' ? `${FORMS}ondnc` : `${FORMS}oidn?id=${number}`;
}
