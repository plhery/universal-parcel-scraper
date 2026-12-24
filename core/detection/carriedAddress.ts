/**
 * The address Amazon SES writes, escaped, into a click link's own path: `…awstrack.me/L0/<address>/1/<message>/<signature>`,
 * or `/CL0/<address>/…` on the sender's own host, as Intelcom's and bpost's emails link. Throws where an escape doesn't decode.
 */
export function pathCarriedAddress(url: URL): string | undefined {
  const escaped = /^\/C?L0\/(https?(?::|%3A)%2F%2F[^/]+)\//i.exec(url.pathname)?.[1];
  return escaped === undefined ? undefined : decodeURIComponent(escaped);
}
