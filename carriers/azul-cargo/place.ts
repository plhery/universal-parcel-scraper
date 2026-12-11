// A terminal named by its town, state and airport code: "Terminal de cargas Campo Grande/MS - CGR", or the airport's own
// name, "Aeroporto Exemplo/RN - XXX".
const TERMINAL = /^(?:Terminal de cargas|Aeroporto) (.{1,80}?)\/([A-Z]{2}) - [A-Z0-9]{3}$/;
// A scan's terminal after its wording and a comma.
const AFTER_WORDING = /^(.*?)\s*,\s*((?:Terminal de cargas|Aeroporto) .*)$/;

/** A terminal's town and state, "Campo Grande, MS", else nothing. */
export function azulCargoTerminal(text: string): string {
  const match = TERMINAL.exec(text);
  return match ? `${match[1]!.trim()}, ${match[2]}` : '';
}

/** A scan's title as its wording and the town and state of the terminal that follows it after a comma, if any. */
export function azulCargoTitle(title: string): { wording: string; location: string } {
  const [, wording = title, after = ''] = AFTER_WORDING.exec(title) ?? [];
  return { wording, location: azulCargoTerminal(after) };
}
