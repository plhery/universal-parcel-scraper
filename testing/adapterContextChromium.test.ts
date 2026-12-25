import { vi } from 'vitest';
import { honorsTheLookupContext } from './adapterContextSuite.js';

vi.mock('playwright-core', () => ({ chromium: { launch: vi.fn() } }));

honorsTheLookupContext('with a local Chromium alone');
