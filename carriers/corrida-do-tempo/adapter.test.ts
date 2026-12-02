import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// The unknown fixture is the page's answer to its form's own example code; the found card is synthetic,
// in the older portal version's layout that the site's stylesheet styles: no shipment has been seen found.
const UNKNOWN_PAGE = readFileSync(new URL('./fixtures/unknown.html', import.meta.url), 'utf8');
const EXAMPLE = /Ex: (\d{12})/.exec(UNKNOWN_PAGE)![1]!;
const PARCEL = '000000000778';
const CARD = `<section class="search-tracking"><div class="container account-container"><div class="card card-tracking">
  <form method="GET" action="https://corridadotempo.pt/seguir-servico"><label class="search-label">Código do Serviço</label>
  <input value="${PARCEL}" name="tracking" type="text"></form></div></div></section>
  <div class="card card-tracking"><div class="details-box"><h4>TRK#${PARCEL}</h4><table class="table">
  <tr><td class="field">Referência</td><td>SAMPLE-1</td></tr></table></div>
  <table class="table table-history"><tr><th>Data</th><th>Hora</th><th>Estados</th><th>Armazém</th><th>Detalhes</th><th>Observações</th></tr>
  <tr><td>2026-04-08</td><td>09:05</td><td class="status">Em distribuição</td><td>Vale Sintético</td><td class="details">O serviço saiu para entrega.</td><td></td></tr>
  <tr><td>2026-04-08</td><td>07:40</td><td class="status">Recolhido</td><td></td><td class="details">O serviço foi recolhido pelo estafeta</td><td></td></tr>
  </table></div>`;
const html = (body: string) => new Response(body.startsWith('<!DOCTYPE') ? body : `<!DOCTYPE html><html lang="pt"><body>${body}</body></html>`,
  { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const replying = (body: string) => vi.fn<typeof fetch>().mockImplementation(async () => html(body));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Corrida do Tempo', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Corrida do Tempo', 'Corrida do Tempo - Serviço de Estafetas']) expect(carrierIdFromName(name), name).toBe('corrida-do-tempo');
    expect(detectCarrierMatch(PARCEL).candidates ?? []).not.toContain('corrida-do-tempo');
  });

  it('asks its own route for the whole number and reads the older card newest first on wall clocks', async () => {
    const fetcher = replying(CARD);
    const result = await carrier(fetcher).track({ number: ` ${PARCEL.slice(0, 6)} ${PARCEL.slice(6)} ` });
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://corridadotempo.pt/seguir-servico?tracking=${PARCEL}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Em distribuição',
      last_update: null, last_update_local: '2026-04-08T09:05:00', expected_delivery: null });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location])).toEqual([
      ['2026-04-08T09:05:00', 'Em distribuição', 'Vale Sintético'],
      ['2026-04-08T07:40:00', 'Recolhido', undefined],
    ]);
    expect(JSON.stringify(result)).not.toContain('SAMPLE-1');
  });

  it('reads its own notice under the form as not found only when the form echoes the whole number', async () => {
    await expect(carrier(replying(UNKNOWN_PAGE)).track({ number: EXAMPLE })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(replying(UNKNOWN_PAGE)).track({ number: PARCEL })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('reads another page, the other portal version’s notice included, as a schema failure and never as not found', async () => {
    const otherNotice = UNKNOWN_PAGE.replace('Nenhum serviço encontrado com o código indicado.', 'Envio não encontrado.');
    const otherCard = `<div class="shipment"><h2>Serviço ${EXAMPLE}</h2><ul><li>2026-04-08 09:05 Entregue</li></ul></div>`;
    for (const page of [otherNotice, otherCard]) {
      await expect(carrier(replying(page)).track({ number: EXAMPLE })).rejects.toMatchObject({ kind: 'schema' });
    }
  });

  it('refuses what is no twelve-digit code without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [PARCEL.slice(1), `${PARCEL}0`, `A${PARCEL.slice(1)}`, `${PARCEL},${EXAMPLE}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
