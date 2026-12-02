import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// Made-up numbers, and synthetic pages in the portal's layout: no Transportes Cardoso & Irmão shipment has been seen found.
const PARCEL = '000000000728';
const UNKNOWN = '000000000828';
const CARD = `<div class="card card-tracking"><div class="details-box"><h4>TRK#${PARCEL}</h4><table>
  <tr><td>Referência</td><td>#SAMPLE-1</td></tr><tr><td>Prev. Entrega</td><td>2026-04-09 até 19:00</td></tr></table></div>
  <table class="table table-history"><thead><tr><th>Data</th><th>Hora</th><th>Estados</th><th>Armazém</th><th>Detalhes</th><th>Observações</th></tr></thead><tbody>
  <tr><td>2026-04-08</td><td>09:05</td><td><span class="label">Em distribuição</span></td><td>Vale Sintético</td><td>O envio saiu para entrega.</td><td></td></tr>
  <tr><td>2026-04-07</td><td>18:02</td><td><span class="label">Recolhido</span></td><td></td><td>O seu envio foi recolhido pelo estafeta</td><td></td></tr>
  </tbody></table></div>`;
const NOTICE = (number: string) => `<h4>Não encontrámos correspondências para o código de envio <b>"${number}"</b>.</h4>`;
const html = (body: string) => new Response(`<!DOCTYPE html><html lang="pt"><body>${body}</body></html>`, { headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const replying = (body: string) => vi.fn<typeof fetch>().mockImplementation(async () => html(body));
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Transportes Cardoso & Irmão', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Transportes Cardoso & Irmão', 'TCI - Transportes Cardoso e Irmão', 'TCI - Cardoso & Irmão, S.A.']) expect(carrierIdFromName(name), name).toBe('transportes-cardoso-irmao');
    expect(detectCarrierMatch(PARCEL).candidates ?? []).not.toContain('transportes-cardoso-irmao');
  });

  it('asks its own tenant of the portal for the whole number and reads the card newest first on wall clocks', async () => {
    const fetcher = replying(CARD);
    const result = await carrier(fetcher).track({ number: ` ${PARCEL.slice(0, 6)} ${PARCEL.slice(6)} ` });
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://cardosoirmao.com/pt/tracking?tracking=${PARCEL}`);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Em distribuição',
      last_update: null, last_update_local: '2026-04-08T09:05:00', expected_delivery: '2026-04-09' });
    expect(result.events!.map((event) => [event.local_time, event.description, event.location, event.stage ?? null])).toEqual([
      ['2026-04-08T09:05:00', 'Em distribuição', 'Vale Sintético', 'out_for_delivery'],
      ['2026-04-07T18:02:00', 'Recolhido', undefined, null],
    ]);
    expect(JSON.stringify(result)).not.toContain('SAMPLE-1');
  });

  it('reads the no-match notice as not found only for the whole number asked', async () => {
    await expect(carrier(replying(NOTICE(UNKNOWN))).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(carrier(replying(NOTICE(UNKNOWN))).track({ number: PARCEL })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('refuses what is no twelve-digit code without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of [PARCEL.slice(1), `${PARCEL}0`, `A${PARCEL.slice(1)}`, `${PARCEL},${UNKNOWN}`]) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
