import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import statuses from './statuses.json' with { type: 'json' };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
// A row's wording is one of the tracker's templates with its clocks filled in: `{time}` stands for the rest of a
// booking row and for a date or a date and time elsewhere. The closing full stop is optional.
const TEMPLATES: readonly { code: string; pattern: RegExp; stage: Stage }[] = statuses.entries.map((entry) => ({
  code: entry.code,
  pattern: new RegExp(`^${escape(entry.wording.replace(/。$/, '')).replace(escape('{time}'),
    entry.wording.endsWith('{time}') ? '.+' : '\\d{4}-\\d{2}-\\d{2}(?: \\d{2}:\\d{2}(?::\\d{2})?)?')}。?$`),
  stage: entry.stage as Stage,
}));

/** The code of the tracker's template a row's wording fills in, if it is one. */
export function aafCode(wording: string): string | undefined {
  const text = wording.trim();
  return TEMPLATES.find(({ pattern }) => pattern.test(text))?.code;
}

/** AAF's map: a row by the template its wording fills in. Other rows take the shared wording rules. */
export const statusMap: CarrierStatusMap = {
  stage: (code, wording) => {
    const template = code ?? aafCode(wording);
    return TEMPLATES.find((entry) => entry.code === template)?.stage;
  },
  gaps: [],
};
