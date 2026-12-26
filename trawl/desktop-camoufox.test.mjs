import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { desktopCamoufox, desktopLaunchOptions, launchDesktopCamoufox } from './desktop-camoufox.mjs';

test('the desktop browser shows Windows or macOS and keeps proxied traffic closed', () => {
  const options = desktopLaunchOptions({ timeoutMs: 30_000 });
  assert.deepEqual(options.os, ['windows', 'macos']);
  assert.equal(options.timeout, 30_000);
  assert.equal(options.firefox_user_prefs['network.proxy.failover_direct'], false);
  assert.equal(options.handleSIGTERM, false);
  assert.equal('timeout' in desktopLaunchOptions(), false);
});

test('it launches through the pool\'s own launcher', async () => {
  const seen = [];
  assert.equal(await launchDesktopCamoufox({ timeoutMs: 5, load: async () => ({ Camoufox: async options => { seen.push(options); return 'browser'; } }) }), 'browser');
  assert.deepEqual(seen, [desktopLaunchOptions({ timeoutMs: 5 })]);
});

test('a lookup with too little time left for a launch runs in the pool', async () => {
  const pool = { browser: 'pool' };
  assert.equal(await desktopCamoufox.run(pool, { remaining: () => 30_000 }, async handle => handle), pool);
});

test('the installer runs ZTO in the desktop browser, and Docker ships it', () => {
  const install = readFileSync(new URL('./install.mjs', import.meta.url), 'utf8');
  assert.match(install, /desktopCamoufox\.run\(handle, budget, desktop => runZtoBrowser\(\{ \.\.\.carrierRun, handle: throughExit\(desktop, siteExit\),/);
  assert.match(readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8'),
    /COPY desktop-camoufox\.mjs \/app\/packages\/tiers\/src\/utils\/desktop-camoufox\.mjs/);
});
