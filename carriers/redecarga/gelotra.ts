/**
 * The guest tracker of Gelotra, a Colombian transport management system for road cargo and parcel
 * firms that gives each firm its own host, `<tenant>.gelotra.com`. `GET /rastrearguia?guia=<guide>`
 * answers a server-rendered page without a session: the search form, which repeats the guide asked,
 * the firm's logo, and the guide's timeline oldest first, or the platform's sentence for a guide the
 * firm holds nothing for. A host the platform does not know for a firm shows another firm's logo.
 */
import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { gelotraStage, type GelotraWordings } from './status.js';

export interface GelotraTenant {
  /** The catalog id, which errors carry as their provider. */
  readonly carrier: string;
  /** The firm's name, as error messages give it. */
  readonly provider: string;
  /** The firm's host on the platform, as `redecarga.gelotra.com`. */
  readonly host: string;
  /** The alt text of the firm's logo on its tracker, which tells its page from another firm's. */
  readonly brand: string;
  /** Wordings seen on this firm's tracker, beyond the platform's. */
  readonly wordings?: GelotraWordings;
}

const NOT_FOUND = 'No se encontraron resultados. Verifica el número de guía e inténtalo de nuevo.';
// The guide printed on the receipt: its prefix and number, letters and digits.
const GUIDE = /^(?=[A-Z]*\d)[A-Z0-9]{1,32}$/;
const BLOCKED = /_cf_chl_opt|<title>\s*(?:Just a moment|Access Denied|Attention Required)|_Incapsula_Resource/i;
// "Destino C.L. DUITAMA": the leg's destination beside a departure, not where the guide is.
const DESTINATION = /^Destino\b/i;

/** The firm's tracker page. */
export function gelotraSearchUrl(tenant: GelotraTenant): string {
  return `https://${tenant.host}/rastrearguia`;
}

/** A guide as the tracker takes it: the whole guide, prefix included, in capitals. */
export function normalizeGelotraGuide(raw: string, tenant: GelotraTenant): string {
  const number = raw.trim().toUpperCase();
  if (!GUIDE.test(number)) {
    throw new InvalidInputError(tenant.carrier, `${tenant.provider} requires the complete guide from the shipping receipt`);
  }
  return number;
}

function localClock(value: string, tenant: GelotraTenant): string {
  const match = /^\d{4}-\d{2}-\d{2} (?:\d{2}:\d{2})(:\d{2}| [AP]M)?$/.exec(value);
  if (!match) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid scan clock`);
  const suffix = match[1];
  const format = suffix?.startsWith(' ') ? 'yyyy-MM-dd hh:mm a' : suffix ? 'yyyy-MM-dd HH:mm:ss' : 'yyyy-MM-dd HH:mm';
  const date = DateTime.fromFormat(value, format, { zone: 'UTC', locale: 'en' });
  if (!date.isValid) throw new SchemaError(tenant.carrier, `${tenant.provider} returned an invalid scan clock`);
  return date.toFormat(suffix?.startsWith(':') ? "yyyy-MM-dd'T'HH:mm:ss" : "yyyy-MM-dd'T'HH:mm");
}

/**
 * One firm's tracker page for one guide. Each event is a wall clock, to the minute or the second,
 * and a wording, with the office or logistics centre after it in its own span on some firms'
 * trackers. The delivery summary, the documents and the event icons are not read.
 */
export function parseGelotra(html: string, number: string, tenant: GelotraTenant): CarrierResult {
  const { carrier, provider } = tenant;
  if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(carrier, `${provider} returned a browser check`);
  const $ = load(html);
  const form = $('form[action="/rastrearguia"]');
  if (clean($('title').text()) !== 'Rastreo de encomiendas' || form.length !== 1
    || $('img').filter((_, image) => $(image).attr('alt') === tenant.brand).length !== 1
    || clean(form.find('h1').text()) !== 'Rastrea tu envío') {
    throw new SchemaError(carrier, `${provider} changed its guest tracker`);
  }
  if (form.find('#guia').length !== 1 || form.find('#guia').attr('value') !== number) {
    throw new IndeterminateError(carrier, `${provider} returned a different guide`);
  }

  const result = $('.gel-rastreo-results');
  const timeline = result.find('table.gel-rastreo-timeline');
  if (result.length !== 1) throw new SchemaError(carrier, `${provider} omitted its tracking result`);
  if (!timeline.length && clean(result.find('.gel-rastreo-empty').text()) === NOT_FOUND) throw new NotFoundError(carrier);
  const rows = timeline.children('tbody').children('tr');
  if (timeline.length !== 1 || !rows.length || rows.length > 500) {
    throw new SchemaError(carrier, `${provider} changed its guide timeline`);
  }

  // Every document link names the guide it serves: the guide, its invoice and its attachments.
  for (const anchor of $('a.gel-rastreo-download').toArray()) {
    const url = URL.parse($(anchor).attr('href') ?? '', gelotraSearchUrl(tenant));
    const linked = $(anchor).attr('data-rastreo-guia');
    if ((url?.pathname.startsWith('/rastreo/descargar') && url.searchParams.get('guia') !== number)
      || (linked !== undefined && linked !== number)) {
      throw new IndeterminateError(carrier, `${provider} returned documents for a different guide`);
    }
  }

  const events = rows.toArray().map((row): CarrierEvent => {
    const cells = $(row).children('td');
    const cell = cells.last();
    const stamp = cell.children('.fecha');
    const detail = cell.children('.detalle');
    const label = detail.length
      ? detail.contents().filter((_, node) => node.nodeType === 3).text()
      : cell.contents().filter((_, node) => node.nodeType === 3).text();
    const description = clean(label, 180).replace(/\s*-$/, '');
    const place = detail.children('span');
    if (cells.length !== 2 || stamp.length !== 1 || !description || place.length > 1) {
      throw new SchemaError(carrier, `${provider} changed its scan fields`);
    }
    const location = clean(place.text(), 120);
    const stage = gelotraStage(description, tenant.wordings);
    return {
      local_time: localClock(clean(stamp.text(), 35), tenant), description,
      ...(location && { original_description: clean(detail.text(), 300) }),
      ...(location && !DESTINATION.test(location) && { location }),
      ...(stage && { stage, stage_source: 'explicit_mapping' }),
    };
  }).reverse().sort((a, b) => b.local_time!.localeCompare(a.local_time!));

  const latest = events[0]!;
  const stage = gelotraStage(latest.description!, tenant.wordings);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'explicit_mapping' }),
    last_status_text: latest.description, last_update: null, last_update_local: latest.local_time,
    expected_delivery: null, events: events.slice(0, 100),
    ...(events.length > 100 && { history_truncated: true }),
  };
}

/**
 * The adapter of a firm that tracks its guides on its own Gelotra host. No recognition: no
 * detection rule offers these firms for their guides, so preflight never asks them.
 */
export const gelotraAdapter = (tenant: GelotraTenant): AdapterFactory => (environment) => ({
  id: tenant.carrier, recordsSteps: true, steps: ['direct'],
  async track(input, context = {}) {
    const number = normalizeGelotraGuide(input.number, tenant);
    const url = new URL(gelotraSearchUrl(tenant));
    url.searchParams.set('guia', number);
    return runSteps({
      carrier: tenant.carrier, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
    }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const { bytes } = await fetchBounded(url, {
          signal,
          headers: { Accept: 'text/html', 'Accept-Language': 'es-CO', 'User-Agent': userAgentOf(environment.userAgent) },
        }, {
          provider: tenant.carrier, fetcher: environment.fetcher, timeoutMs: remainingMs, maxBytes: 512 * 1024,
          redirect: 'error',
        });
        return parseGelotra(decodeText(bytes), number, tenant);
      },
    }]);
  },
});
