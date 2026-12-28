// A translated sentence around a piece of markup (a name in bold, a code
// sample): translate without the value, so the `{name}` placeholder is left in
// place, then put the element between the two halves. Each language places
// the name where its own sentence needs it.

/** The text before and after `{name}` in a message; the whole message and '' when it has no such placeholder. */
export function around(message: string, name: string): [string, string] {
  const marker = `{${name}}`;
  const at = message.indexOf(marker);
  return at < 0 ? [message, ''] : [message.slice(0, at), message.slice(at + marker.length)];
}
