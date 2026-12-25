import { vi } from 'vitest';
import { honorsTheLookupContext } from './adapterContextSuite.js';

vi.mock('playwright-core', () => ({ chromium: { launch: vi.fn() } }));

honorsTheLookupContext('with the browser service and a local Chromium');
