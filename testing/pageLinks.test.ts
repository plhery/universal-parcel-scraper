import { describe, expect, it } from 'vitest';
import { landedHome, languageOf, pageLinkVerdict } from './pageLinks.js';

// GENERATED page texts.
const page = (url: string, text: string, status = 200) => ({ status, url, title: 'Tracking', text });
const TRACK = 'https://www.carrier.example/fr/suivi?number=ZZ000000000ZZ';

describe('what a reader finds behind a carrier link', () => {
  it('names the language by the page\'s words', () => {
    expect(languageOf('Geben Sie Ihre Sendungsnummer ein und der Status Ihrer Sendung erscheint')).toBe('de');
    expect(languageOf('Entrez votre numéro pour suivre vos colis et les retours')).toBe('fr');
    expect(languageOf('Inserisci il numero della tua spedizione per cercarla')).toBe('it');
    expect(languageOf('Introduce el número de tu envío y consulta el seguimiento')).toBe('es');
    expect(languageOf('Consulte a sua encomenda: o objeto não foi encontrado')).toBe('pt');
    expect(languageOf('Wpisz numer przesyłki. Nie znaleziono paczki')).toBe('pl');
    expect(languageOf('Enter the number of your parcel')).toBe('en');
    expect(languageOf('ZZ000000000ZZ 12:30')).toBeNull();
  });

  it('tells the front page from the page linked', () => {
    expect(landedHome(TRACK, 'https://www.carrier.example/')).toBe(true);
    expect(landedHome(TRACK, 'https://m.carrier.example/fr/index.html')).toBe(true);
    // A single-page tracker keeps its route after the #.
    expect(landedHome(TRACK, 'https://www.carrier.example/#/track/ZZ000000000ZZ')).toBe(false);
    expect(landedHome(TRACK, 'https://www.carrier.example/?number=ZZ000000000ZZ')).toBe(false);
    expect(landedHome('https://track.carrier.example/', 'https://track.carrier.example/')).toBe(false);
  });

  it('finds a page that lost the number, or its language', () => {
    const link = { url: TRACK, number: 'ZZ000000000ZZ', locale: 'fr' };
    const french = 'Suivez votre colis avec les numéros et vos avis : ZZ 000 000 000 ZZ';
    expect(pageLinkVerdict(link, page(TRACK, french))).toBe('answers');
    expect(pageLinkVerdict(link, page(TRACK, 'Suivez votre colis'))).toBe('lost');
    expect(pageLinkVerdict(link, page(TRACK, 'Suivez votre colis'), { numberTaken: true })).toBe('answers');
    const english = 'Track your parcel with the number and your postcode: ZZ000000000ZZ';
    expect(pageLinkVerdict(link, page(TRACK, english))).toBe('language');
    expect(pageLinkVerdict(link, page(TRACK, english), { htmlLang: 'fr-FR' })).toBe('answers');
  });

  it('follows a tracker to its front page or its own other site', () => {
    const front = { url: 'https://track.carrier.example/de/?id=1', tracker: /^https:\/\/track\.carrier\.example\/en/ };
    expect(pageLinkVerdict(front, page('https://track.carrier.example/de', 'Sendung nicht gefunden'))).toBe('answers');
    expect(pageLinkVerdict({ url: 'https://track.carrier.example/de/parcel?id=1' }, page('https://track.carrier.example/de', 'Nicht gefunden'))).toBe('home');
    const link = { url: TRACK, number: 'ZZ000000000ZZ', locale: 'de' };
    const other = 'https://www.parcels.example/verfolgung?match=ZZ000000000ZZ';
    expect(pageLinkVerdict(link, page(other, 'Verfolge die Sendung und dein Paket ZZ000000000ZZ'))).toBe('answers');
    expect(pageLinkVerdict(link, page(other, 'ZZ000000000ZZ', 404))).toBe('missing');
  });

  it('takes a tracker\'s own page for an unknown number under a missing page\'s status', () => {
    const link = { url: TRACK, number: 'ZZ000000000ZZ', absence: { status: 404 as const, marker: /holds no such parcel/ } };
    expect(pageLinkVerdict(link, page(TRACK, 'The carrier holds no such parcel: ZZ000000000ZZ', 404))).toBe('answers');
    expect(pageLinkVerdict(link, page(TRACK, 'The carrier holds no such parcel', 404))).toBe('lost');
    expect(pageLinkVerdict(link, page(TRACK, 'Page not found', 404))).toBe('missing');
    expect(pageLinkVerdict(link, page(TRACK, 'The carrier holds no such parcel', 410))).toBe('missing');
  });

  it('keeps a bot check apart from a dead page', () => {
    expect(pageLinkVerdict({ url: TRACK }, page(TRACK, 'Please slide to verify'))).toBe('blocked');
    expect(pageLinkVerdict({ url: TRACK }, page(TRACK, 'Access denied', 403))).toBe('blocked');
    expect(pageLinkVerdict({ url: TRACK }, page(TRACK, 'Not found', 404))).toBe('missing');
    expect(pageLinkVerdict({ url: TRACK }, page('https://www.carrier.example/', 'Bienvenue'))).toBe('home');
    expect(pageLinkVerdict({ url: TRACK }, page('https://parked.example/', 'Buy this name'))).toBe('moved');
    expect(pageLinkVerdict({ url: TRACK }, { error: 'getaddrinfo ENOTFOUND' })).toBe('gone');
  });
});
