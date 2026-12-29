import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CARRIERS } from '../core/catalog/index.js';
import type { CarrierId } from '../generated/catalog.js';
import {
  carriersWithoutSearchPage, countNumberFields, FIELD_SELECTOR, NUMBER_FIELD_SCRIPT, pagesOfPart, searchFieldReveals, uncheckedSearchPages,
} from './trackingSearchPages.js';

/** The fields the check counts in a page body. A field is laid out unless it is marked hidden. */
function numberFields(body: string): number {
  const { document } = parseHTML(`<html><body>${body}</body></html>`);
  const elements = [...document.querySelectorAll(FIELD_SELECTOR)];
  for (const element of elements) {
    const size = element.hasAttribute('data-hidden') ? 0 : 40;
    element.getBoundingClientRect = () => ({ width: size * 5, height: size }) as DOMRect;
  }
  vi.stubGlobal('getComputedStyle', () => ({ visibility: 'visible' }));
  return countNumberFields(elements);
}

describe('carrier search pages', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('shares the pages out between the canary\'s runners, each page to one of them', () => {
    const pages = ['a', 'b', 'c', 'd', 'e'];
    expect([pagesOfPart(pages, '1/2'), pagesOfPart(pages, '2/2'), pagesOfPart(pages)]).toEqual([['a', 'c', 'e'], ['b', 'd'], pages]);
    for (const part of ['3/2', '0/2', '1']) expect(() => pagesOfPart(pages, part), part).toThrow(/CANARY_PART/);
  });

  it('counts a tracking field, including the editable box a tag widget draws over its text area', () => {
    expect(numberFields('<input type="text" placeholder="Tracking number">')).toBe(1);
    // Integraa turns autofill off on its barcode field this way.
    expect(numberFields('<input type="text" name="sorting_product_barcode" autocomplete="new-password">')).toBe(1);
    expect(numberFields('<tags><span contenteditable="" role="textbox"></span></tags><textarea data-hidden></textarea>')).toBe(1);
    // Patuen's tracker takes its numbers in an editable box with a placeholder.
    expect(numberFields('<div contenteditable="true" placeholder="請輸入物流單號，多個物流單號由回車分隔"></div>')).toBe(1);
    expect(numberFields('<div contenteditable="true" placeholder="Search the site"></div>')).toBe(0);
    // YouYi's box has a form name, and DPX Express's an id that names tracking.
    expect(numberFields('<div contenteditable="true" name="srk" class="inputDiv"></div>')).toBe(1);
    expect(numberFields('<div id="Tracking-nos" contenteditable="true"></div>')).toBe(1);
    // On phones GoWorld Express's CodeMirror box edits its lines in place over a hidden text area.
    expect(numberFields('<textarea data-hidden></textarea><div class="CodeMirror-code" contenteditable="true"></div>')).toBe(1);
  });

  it('skips hidden, disabled, sign-in and site search fields, and boxes that are not editable text fields', () => {
    expect(numberFields([
      '<input type="text" data-hidden>',
      '<input type="text" disabled>',
      '<input type="text" name="email">',
      '<input type="text" name="user" autocomplete="current-password">',
      '<input type="text" name="UserId" placeholder="User ID">',
      '<input type="text" name="q" placeholder="Search">',
      '<input type="checkbox">',
      '<span contenteditable="false" role="textbox"></span>',
      '<div contenteditable=""></div>',
    ].join(''))).toBe(0);
    expect(numberFields('<input type="search" name="q" placeholder="Search by tracking number">')).toBe(1);
    // Mongol Infinity Post names its field q and asks for the parcel's number in Mongolian.
    expect(numberFields('<input type="text" name="q" placeholder="Илгээмжийн дугаараа оруулна уу!">')).toBe(1);
    // Benniao names its field keyword and asks for the waybill in Chinese.
    expect(numberFields('<input type="text" name="keyword" placeholder="请输入运单号查询快件信息">')).toBe(1);
    // Cambodia Post names its field search and asks for the code number in Khmer.
    expect(numberFields('<input type="text" name="search" placeholder="បំពេញលេខកូដ">')).toBe(1);
    // cargo-partner names its field query and asks for air waybills by their abbreviations.
    expect(numberFields('<input type="text" name="query" placeholder="Please enter: SPOT-ID, HAWB, Direct AWB">')).toBe(1);
    // Szhst56 names its waybill list s, like its header's site search.
    expect(numberFields('<input type="text" name="s"><textarea name="s"></textarea>')).toBe(1);
    // MACS asks for a container number in a box whose placeholder starts with Search.
    expect(numberFields('<input type="text" placeholder="Search Containers">')).toBe(1);
  });

  it('counts a field whose placeholder asks for a number over a leftover sign-in label, outside a sign-in form', () => {
    // Jet Cargo Service's tracker keeps its template's aria-label.
    expect(numberFields('<input type="text" placeholder="Ingrese aquí su número de órden" aria-label="Recipient\'s username">')).toBe(1);
    expect(numberFields('<form><input type="text" name="username" placeholder="Customer number"><input type="password"></form>')).toBe(0);
    expect(numberFields('<input type="text" name="login" placeholder="Login or tracking number">')).toBe(0);
  });

  it('counts the same fields with the page script, in open shadow roots too, where locators fail', () => {
    const { document } = parseHTML('<html><body><input type="text" name="email"><div id="widget"></div>'
      + '<input type="text" placeholder="Air Waybill No."></body></html>');
    document.getElementById('widget')!.attachShadow({ mode: 'open' }).innerHTML = '<textarea></textarea><input type="text" data-hidden>';
    for (const element of [document, document.getElementById('widget')!.shadowRoot!].flatMap((root) => [...root.querySelectorAll('input, textarea')])) {
      const size = element.hasAttribute('data-hidden') ? 0 : 40;
      element.getBoundingClientRect = () => ({ width: size * 5, height: size }) as DOMRect;
    }
    expect(runInNewContext(NUMBER_FIELD_SCRIPT, { document, getComputedStyle: () => ({ visibility: 'visible' }) })).toBe(2);
  });

  it('names a search page for every carrier with a tracking link, or says why it has none', () => {
    const missing = Object.values(CARRIERS)
      .filter((carrier) => carrier.trackingUrl && !carrier.trackingSearchUrl && !carriersWithoutSearchPage[carrier.id])
      .map((carrier) => carrier.id);
    expect(missing, 'Add portal.searchUrl to carrier.json or a reason to carriersWithoutSearchPage').toEqual([]);
  });

  it('keeps reasons only for carriers without a search page', () => {
    for (const carrier of Object.keys(carriersWithoutSearchPage) as CarrierId[]) {
      expect(CARRIERS[carrier].trackingSearchUrl, carrier).toBeUndefined();
    }
  });

  it('keeps exclusions from the weekly check only for carriers with a search page', () => {
    for (const carrier of Object.keys(uncheckedSearchPages) as CarrierId[]) {
      expect(CARRIERS[carrier].trackingSearchUrl, carrier).toBeDefined();
    }
  });

  it('keeps controls to tap only for search pages the weekly check opens', () => {
    for (const carrier of Object.keys(searchFieldReveals) as CarrierId[]) {
      expect(CARRIERS[carrier].trackingSearchUrl, carrier).toBeDefined();
      expect(uncheckedSearchPages[carrier], carrier).toBeUndefined();
    }
  });
});
