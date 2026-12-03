/**
 * ServiPost's tracker. The page at localizador.servipost.es/localizador is a Livewire form
 * (`localizador-estado-form`): a lookup posts the component's state, with the code as `data.localizador` and a
 * call to `submit`, to `/livewire/update` in the page's session. The component's new state carries the code
 * back, the latest status as words (`estado`) and the colour the page gives it (`estadoColorClass`). A code it
 * holds nothing for gets the status "No existe". The page shows the status alone, without a date, and no history.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'ServiPost';
// The page is about 20 kB and an update about 13 kB.
export const SERVIPOST_MAX_BYTES = 256 * 1024;
export const COMPONENT = 'localizador-estado-form';
// ServiPost publishes no layout: 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{4,38}[A-Z0-9]$/;
// The tracker's status for a code it does not hold.
const NOT_FOUND = /^no\s+existe\.?$/i;
const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|captcha-delivery|awswaf/i;
const ENTITIES: Readonly<Record<string, string>> = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", '#039': "'", '#39': "'", '#x27': "'" };

/** ServiPost's statuses are free Spanish text without codes: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A ServiPost code, upper case and without spaces. */
export function normalizeServipostNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} codes are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** An HTML attribute's value as the browser reads it, for the entities Blade writes. */
function attribute(value: string): string {
  return value.replace(/&(quot|amp|lt|gt|apos|#0?39|#x27);/g, (_, name: string) => ENTITIES[name] ?? '');
}

/** The tracking form's state and the session's CSRF token, from the page. */
export function readServipostForm(html: string): { snapshot: string; token: string } {
  if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  const token = /\bdata-csrf="([A-Za-z0-9]{20,100})"/.exec(html)?.[1] ?? /<meta\s+name="csrf-token"\s+content="([A-Za-z0-9]{20,100})"/.exec(html)?.[1];
  const snapshot = [...html.matchAll(/\bwire:snapshot="([^"]{1,20000})"/g)].map((match) => attribute(match[1]!))
    .find((candidate) => {
      try {
        const parsed: unknown = JSON.parse(candidate);
        return isRecord(parsed) && isRecord(parsed.memo) && parsed.memo.name === COMPONENT;
      } catch {
        return false;
      }
    });
  if (!token || !snapshot) throw new SchemaError(PROVIDER, `${PROVIDER} page has no tracking form`);
  return { snapshot, token };
}

/** The tracking component's state in an update's reply. */
function componentState(body: string): { data: Record<string, unknown>; errors: unknown } {
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const component: unknown = isRecord(reply) && Array.isArray(reply.components) && reply.components.length === 1 ? reply.components[0] : null;
  if (!isRecord(component) || typeof component.snapshot !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid update`);
  let state: unknown;
  try {
    state = JSON.parse(component.snapshot);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid component state`);
  }
  if (!isRecord(state) || !isRecord(state.data) || !isRecord(state.memo) || state.memo.name !== COMPONENT) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid component state`);
  }
  return { data: state.data, errors: state.memo.errors };
}

/** The code the component looked up: Livewire keeps the form's fields as `[{ localizador }, { s: 'arr' }]`. */
function lookedUp(data: Record<string, unknown>): string | null {
  const fields: unknown = Array.isArray(data.data) ? data.data[0] : data.data;
  return isRecord(fields) && typeof fields.localizador === 'string' ? fields.localizador : null;
}

/** The status of one code, as the form's update gives it. */
export function parseServipostUpdate(body: string, raw: string): CarrierResult {
  const number = normalizeServipostNumber(raw);
  const { data, errors } = componentState(body);
  // Livewire lists a field the form refused under its name.
  if (isRecord(errors) && Object.keys(errors).length) throw new InvalidInputError(PROVIDER, `${PROVIDER} does not take this code`);
  if (Array.isArray(errors) && errors.length) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid form errors`);
  const asked = lookedUp(data);
  if (asked === null) throw new SchemaError(PROVIDER, `${PROVIDER} returned the form without its code`);
  if (squeeze(asked) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another code`);
  if (data.errorMessage !== null && data.errorMessage !== undefined) {
    if (typeof data.errorMessage !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid error`);
    if (clean(data.errorMessage, 300)) throw new IndeterminateError(PROVIDER, `${PROVIDER} could not complete the lookup`);
  }
  if (data.consultaRealizada !== true) throw new IndeterminateError(PROVIDER, `${PROVIDER} did not run the lookup`);
  if (typeof data.estado !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status`);
  const status = clean(data.estado, 300);
  if (!status) throw new SchemaError(PROVIDER, `${PROVIDER} returned an empty status`);
  if (NOT_FOUND.test(status)) throw new NotFoundError(PROVIDER);

  const worded = classifyWording(status, 'in_transit');
  const staged = worded.source !== 'none';
  return {
    status: staged ? languageStageStatus(worded.stage) : 'unknown',
    ...(staged ? { current_stage: worded.stage, current_stage_source: worded.source } : {}),
    last_status_text: status,
    last_update: null,
    expected_delivery: null,
    summary_only: true,
    events: [],
  };
}
