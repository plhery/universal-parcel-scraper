import { describe, expect, it } from 'vitest';
import { pointPlace } from './index.js';

// Invented shops at real towns: name, street, town.
const town = (point: string, ...countries: string[]) => {
  const place = pointPlace(point, { countries });
  return place && `${place.name} ${place.country}`;
};

describe('the town of a collection point', () => {
  it('is the one its postcode is in, whichever way the country writes them', () => {
    expect(pointPlace('TABAC EXEMPLE\n1 RUE EXEMPLE\n63300 THIERS', { countries: ['FR'] })).toEqual({
      latitude: expect.closeTo(45.86, 1), longitude: expect.closeTo(3.55, 1), precision: 'city', country: 'FR', name: 'Thiers',
    });
    for (const [point, country, found] of [
      ['Paczkomat EXA01M\nul. Przykładowa 1\n20-950 Lublin', 'PL', 'Lublin'],
      ['Kiosk Muster\nMusterstr. 1, 10115 Berlin', 'DE', 'Berlin'],
      ['Tabaccheria Esempio\nVia Esempio 1\n09036 GUSPINI (VS)', 'IT', 'Guspini'],
      ['Papelaria Exemplo\nRua Exemplo 1\n1000-001 LISBOA', 'PT', 'Lisbon'],
      ['Kiosk Voorbeeld\nVoorbeeldstraat 1\n1012AB AMSTERDAM', 'NL', 'Amsterdam'],
      ['Obchod Příklad\nPříkladná 1\n110 00 Praha 1', 'CZ', 'Praha'],
      ['Bolt Példa\nPélda utca 1\n1011 BUDAPEST I. KER.', 'HU', 'Budapest'],
      ['Eksempel Kiosk\nEksempelvej 1\n2100 København Ø', 'DK', 'København'],
      ['POINT RELAIS\n1 RUE EXEMPLE\n69003 LYON 03', 'FR', 'Lyon'],
      ['POINT RELAIS\n1 RUE EXEMPLE\n38000 GRENOBLE CEDEX 9', 'FR', 'Grenoble'],
      ['Post Office\nExample Road\nSW1A 1AA', 'GB', 'London'],
      ['Example Pharmacy\n1 Example St\nHouston, Texas 77002', 'US', 'Houston'],
      ['Paštomatas\nPavyzdžio g. 1, Druskininkai, 66119', 'LT', 'Druskininkai'],
    ] as const) expect(town(point, country), point).toBe(`${found} ${country}`);
  });

  it('is told from its namesakes by the postcode', () => {
    const marcel = (postcode: string) => pointPlace(`TABAC EXEMPLE\n1 RUE EXEMPLE\n${postcode} ST MARCEL`, { countries: ['FR'] });
    expect(marcel('27950')).toMatchObject({ latitude: expect.closeTo(49.1, 0), longitude: expect.closeTo(1.45, 0) });
    // A place its area does not hold, though the one of that name is near it.
    expect(town('Papelaria\nRua Exemplo 1\n4740-611 RIO TINTO', 'PT')).toBeNull();
    expect(marcel('71380')).toMatchObject({ latitude: expect.closeTo(46.77, 0), longitude: expect.closeTo(4.89, 0) });
    // Its area overlaps the next department's, which has a Montagnac too.
    expect(pointPlace('TABAC\n1 RUE EXEMPLE\n34530 MONTAGNAC', { countries: ['FR'] })).toMatchObject({ latitude: expect.closeTo(43.48, 1) });
    // Pornichet's is far from Nantes, where the postcodes that start alike are.
    expect(town('TABAC\n1 RUE EXEMPLE\n44380 PORNICHET', 'FR')).toBe('Pornichet FR');
    // A postcode of elsewhere, or a town the gazetteer does not have there.
    expect(town('TABAC\n1 RUE EXEMPLE\n13001 GUERET', 'FR')).toBeNull();
  });

  it('is on the island its postcode is of', () => {
    expect(town('TABAC\n1 RUE EXEMPLE\n97400 SAINT-DENIS', 'FR')).toBe('Saint-Denis RE');
    expect(town('TABAC\n1 RUE EXEMPLE\n97400 SAINT-DENIS', 'RE')).toBe('Saint-Denis RE');
    expect(town('TABAC\n1 RUE EXEMPLE\n97200 FORT DE FRANCE', 'FR')).toBe('Fort-de-France MQ');
    // Namesakes on the mainland are not meant.
    for (const line of ['38320 LA CUESTA', '07830 SAN JOSE']) expect(town(`Tienda\nCalle Ejemplo 1\n${line}`, 'ES'), line).toBeNull();
  });

  it('is no small town where a village can have its name', () => {
    expect(town('Automat\nPrzykładowa 1\n77-430 Pogórze', 'PL')).toBeNull();
    expect(town('Obchod\nPříkladná 1\n513 01 Proseč', 'CZ')).toBeNull();
    expect(town('Automat\nPrzykładowa 1, Nowa Wieś', 'PL')).toBeNull();
    expect(town('Obchod\nPříkladná 1\nCvikov', 'CZ')).toBeNull();
    expect(town('Obchod\nPříkladná 1\n471 54 Cvikov', 'CZ')).toBe('Cvikov CZ');
  });

  it('is in the likely country its postcode fits', () => {
    expect(town('TABAC\n1 RUE EXEMPLE\n63300 THIERS', 'DE', 'FR')).toBe('Thiers FR');
    expect(town('TABAC\n1 RUE EXEMPLE\n63300 THIERS', 'DE')).toBeNull();
    expect(town('TABAC\n1 RUE EXEMPLE\n63300 THIERS, France', 'DE')).toBe('Thiers FR');
    expect(town('TABAC\n1 RUE EXEMPLE\n63300 THIERS')).toBeNull();
    // One that starts like none of a country's postcodes is another country's, though that one has a town of the name.
    expect(town('Obchod\nPríkladná 1\n917 01 Trnava', 'CZ', 'SK')).toBe('Trnava SK');
    expect(town('Obchod\nPríkladná 1\n917 01 Trnava', 'cz', 'sk')).toBe('Trnava SK');
    expect(town('TABAC\n1 RUE EXEMPLE\n64000 PAU', 'ES', 'FR')).toBe('Pau FR');
    expect(town('Kiosk\nEksempelveien 1\n5802 Bergen', 'BE', 'NO')).toBe('Bergen NO');
    // The postcode and the name fit a town in each.
    expect(town('Relais\n1 Exemple\n67120 MOLSHEIM', 'FR')).toBe('Molsheim FR');
    expect(town('Relais\n1 Exemple\n67120 MOLSHEIM', 'FR', 'DE')).toBeNull();
  });

  it('without a postcode, is the only one of its name in the country', () => {
    expect(town('Automat\nPrzykładowa 1, Gliwice', 'PL')).toBe('Gliwice PL');
    expect(town('Automat\nPrzykładowa 1B lok. 2, Gliwice', 'PL')).toBe('Gliwice PL');
    expect(town('Relais\nAvenue Exemple, Centre Commercial, Villeurbanne, FR')).toBe('Villeurbanne FR');
    expect(town('Tienda Ejemplo\nCalle Ejemplo, 1, Ripollet, Barcelona', 'ES')).toBe('Ripollet ES');
    expect(town('Carrefour\n1 Rue Exemple, Lille, FR', 'BE')).toBe('Lille FR');
    expect(town('Example Office\nCALGARY, AB', 'CA')).toBe('Calgary CA');
    expect(town('Relais\n1234 Rue Exemple, Lille', 'FR')).toBe('Lille FR');
    expect(town('Automat\nPrzykładowa 1, Gliwice', 'DE', 'PL')).toBeNull();
    expect(town('Locker\n1 Rue Exemple, La Trinité, FR')).toBeNull();
    expect(town('Locker\n1 Rue Exemple, Valence, FR')).toBeNull();
    // A longer name starts so.
    expect(town('Tienda\nCalle Ejemplo 1, Santa Cruz', 'ES')).toBeNull();
    // Two letters after a town can be its state or province.
    expect(town('Agência Exemplo\nRua Exemplo, 1, Vitória, ES', 'BR')).toBeNull();
    expect(town('Negozio\nVia Esempio 1, Frosinone, FR', 'IT')).toBeNull();
  });

  it('is not the province that closes the address', () => {
    for (const [address, country, found] of [
      ['Calle Ejemplo, 1\nRipollet, Barcelona', 'ES', 'Ripollet'],
      ['Calle Ejemplo, 1\nGetafe\nMadrid', 'ES', 'Getafe'],
      ['Calle Ejemplo, 1, Bajo, Burgos', 'ES', 'Burgos'],
      ['Via Esempio 1\nMonza, Milano', 'IT', 'Monza'],
      ['Naas, Kildare', 'IE', 'Naas'],
      ['Rua Exemplo, 1\nPetrópolis, Rio de Janeiro', 'BR', 'Petrópolis'],
    ] as const) expect(town(`Example\n${address}`, country), address).toBe(`${found} ${country}`);
    // The town is unknown, farther from the capital than a province's towns are, or written another way.
    for (const [address, country] of [
      ['Main Street, Smallvillage, Kildare', 'IE'], ['Örnek Cad. 1\nAlanya, Antalya', 'TR'], ['Calle Ejemplo, 1, Rozas de Madrid, Las, Madrid', 'ES'],
    ] as const) expect(town(`Example\n${address}`, country), address).toBeNull();
    // Another town stands earlier, or a village whose houses have numbers and no street; a quarter may.
    expect(town('Tienda\nGetafe, Calle Ejemplo 1, Madrid', 'ES')).toBeNull();
    expect(town('Obchod\nRovinka 12, Bratislava', 'SK')).toBeNull();
    expect(town('Relais\nLa Défense, Cnit, Puteaux, FR')).toBe('Puteaux FR');
    // The name is the town, on an address of the province alone.
    expect(town('Getafe\nMadrid', 'ES')).toBeNull();
    // Nor when the town stands after the street's number, or the province before the town.
    for (const [address, country] of [
      ['Calle Ejemplo 1 Ripollet, Barcelona', 'ES'], ['Calle Ejemplo 1\nRipollet (08291), Barcelona', 'ES'], ['Via Esempio 1 Monza, Milano', 'IT'],
      ['Rua Exemplo\nLisboa, Sintra', 'PT'], ['Örnek Cad.\nİstanbul, Gebze', 'TR'], ['Via Esempio\nMilano, Monza', 'IT'],
    ] as const) expect(town(`Example\n${address}`, country), address).not.toBe(`${address.split(', ').at(-1)} ${country}`);
    for (const street of ['Calle Ejemplo 1 bis', 'Calle Ejemplo 1 Bajo', 'Calle Ejemplo 1B Local 2']) expect(town(`Example\n${street}, Burgos`, 'ES'), street).toBe('Burgos ES');
    // Nave is a town of Brescia's province, and a village elsewhere.
    expect(town('Esempio\nVia Esempio 1\nNave, Brescia', 'IT')).toBeNull();
    expect(town('Ejemplo\nCalle Ejemplo 1\nNave 3, Burgos', 'ES')).toBe('Burgos ES');
  });

  it('is not guessed from another line once its postcode was refused, nor from a quarter', () => {
    expect(town('Relais\n99999 INCONNU\nLe Parc', 'FR')).toBeNull();
    expect(town('Kiosk\nMusterstr. 1\n79115 Freiburg-Haslach, Haslach', 'DE')).toBeNull();
    for (const [quarter, country] of [['Gare', 'FR'], ['Le Bourg', 'FR'], ['Centro', 'IT'], ['Vienne', 'FR']] as const) expect(town(`Relais\nRue 1\n${quarter}`, country), quarter).toBeNull();
    expect(town('Example Shop\nUnit B2 2nd Floor', 'GB')).toBeNull();
  });

  it('is not read from a name alone, nor from a Chinese address', () => {
    expect(town('Paris Shop', 'FR')).toBeNull();
    expect(town('Relais\nAvenue de Paris', 'FR')).toBeNull();
    expect(town('示例驿站\n广东省深圳市宝安区示例路1号', 'CN')).toBeNull();
    expect(pointPlace(undefined)).toBeNull();
  });
});
