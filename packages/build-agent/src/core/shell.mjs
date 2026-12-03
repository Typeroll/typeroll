/**
 * Quote one word for a POSIX shell: single quotes, in which nothing expands.
 * JSON.stringify is not shell quoting: `$`, backticks and `\` stay live inside
 * double quotes.
 */
export function shellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:=@%+,-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}
