// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Paul-Louis Hery
/**
 * The shapes of a tracking number inside free text.
 *
 * What it is: the patterns tried when a whole shipping message, or a URL with
 * no matching link rule, is pasted. Apps bundle them as data, so they are
 * licensed under AGPL-3.0-only, as NOTICE says, unlike the scans that use them.
 * What it is not: no scan of its own (candidates.ts) and no carrier decision.
 */
import { AMAZON_NUMBER_PATTERN } from './amazon.js';

// White space inside one line: a number does not go on after a line break where a list or an address starts.
const SPACE = '[^\\S\\r\\n]';
// A date after a space: "DE 24.12.2026", "1234567899 2026-12-24", "1234567899 12月24日".
export const DATE = '(?:(?:\\d{1,2}\\.\\d{1,2}\\.\\d{4}|\\d{1,2}-\\d{1,2}-\\d{4}|\\d{4}-\\d{1,2}-\\d{1,2})(?!\\d)|\\d{1,2}月)';
// Amazon's digits can be printed in groups. Groups that go on after the tenth digit are a bank account's
// ("DE89 3704 0044 0532 …"), and a date after a country's letters is a scan's.
const AMAZON_TEXT_PATTERN = `(?![A-Z]{2}${SPACE}*${DATE})${AMAZON_NUMBER_PATTERN.slice(1, -1).replaceAll('[0-9]', `(?:(?:[.-]|${SPACE})*[0-9])`)}`
  + `(?:(?<=[0-9]{10})|(?!(?:[.:-]|${SPACE})*[0-9]))`;
// The digits of one number, a space, a dot or a hyphen between them. A space beside ten digits or more in one run, or
// before a date, parts two numbers: "123456789012 10115 Berlin". Its look-behind stands after the space: Apple's regex
// engine, which reads these patterns in apps, drops digits when one opens an alternative inside a counted loop.
const DIGIT_GROUPS = `(?:(?:[.-]|${SPACE}(?<![0-9]{10}${SPACE})(?![0-9]{10}|${DATE}))?\\d)`;
// Country codes that are small words in a sentence about a parcel.
const COUNTRY_WORDS = 'al|am|ao|as|at|au|be|by|de|do|er|es|et|il|in|is|it|je|la|me|my|na|ne|no|nu|pm|se|so|to|va|ve|za';

/** A postal number in capitals, then a small word that is a country's code too, then another word. */
export const POSTAL_NUMBER_BEFORE_WORD = new RegExp(`\\b[A-Z]{2}\\s*\\d(?:[\\s.-]?\\d){8}\\s+(?:${COUNTRY_WORDS})(?= +[A-Za-z])`, 'g');

export const TRACKING_CANDIDATE_PATTERNS = [
  // A country's two letters set apart from Amazon's digits are capitals and no abbreviation: "es" in
  // "Su número de seguimiento es 1234567890" and "No." in "Tracking No. 1234567890" are words, not Amazon's.
  new RegExp(`\\b(?![A-Z]{2}[\\s.-])${AMAZON_TEXT_PATTERN}\\b`, 'gi'),
  new RegExp(`\\b(?![A-Z]{2}\\.)${AMAZON_TEXT_PATTERN}\\b`, 'g'),
  // NACEX agency/shipment composites keep their slash boundary (never stripped).
  /\b\d{4}\/\d{8}\b/g,
  // NO LIMIT's shipment numbers are printed with slashes, which normalization drops.
  /\bP\/\d{1,6}\/L[A-Z]{3}\/20\d{2}\b/gi,
  // MRW prints a slash after the office's five digits, which normalization drops.
  /\b\d{5}\/(?:\d{7}|[A-Z]\d{6})\b/gi,
  // An MBE Center's email prints its code with two hyphens, a package's two digits after a third.
  /\b(?:ES|IT)\d{4}-[0-9A-Z]{2}-[0-9A-Z]{10}(?:-\d{2})?\b/gi,
  /\b\d{26}\b/g,
  /\bH\d{15,19}\b/gi,
  // UPS prints its number in groups, and its app without all of the spaces: "1Z999 AA1 0123456784".
  new RegExp(`\\b1Z(?:[A-Z0-9]{16}|(?:${SPACE}?[A-Z0-9]){8}(?:${SPACE}?\\d){8})\\b`, 'gi'),
  /\b1G[A-Z0-9]{10}\b/gi,
  /\b[A-Z]{2}\s*\d(?:[\s.-]?\d){8}[A-Z]{2}\b/gi,
  // After a space, two small letters behind a number in capitals can be a word that others follow: "RR123456785 de Correos",
  // "YW123456785 is on its way". Behind a number typed in small letters they are its country.
  /\b(?![A-Z]{2})[A-Za-z]{2}\s*\d(?:[\s.-]?\d){8}\s+[A-Za-z]{2}\b/g,
  new RegExp(`\\b[A-Z]{2}\\s*\\d(?:[\\s.-]?\\d){8}\\s+(?!(?:${COUNTRY_WORDS}) +[A-Za-z])[A-Za-z]{2}\\b`, 'g'),
  /\b(?:JJD|JVGL)[A-Z0-9]{8,}\b/gi,
  // USPS prints its 22 digits in fours, and its barcode's 420 and ZIP Code before them.
  new RegExp(`\\b(?:420\\d${SPACE}\\d{4}${SPACE}(?:\\d{4}${SPACE})?)?9\\d{3}(?:${SPACE}\\d{4}){4}${SPACE}\\d{2}\\b`, 'g'),
  new RegExp(`\\b\\d${DIGIT_GROUPS}{9,19}\\b`, 'g'),
  // Let catalog rules claim other complete identifiers without copying their shapes here.
  /\b[A-Z0-9]{4,40}\b/gi,
];
