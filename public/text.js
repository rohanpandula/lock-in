// Use the same character boundaries as Swift's String.prefix when a field
// crosses between the browser, the server and the phone.
const characters = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

export function limitText(text, count) {
  if (text.length <= count) return text;
  if (!characters) return Array.from(text).slice(0, count).join('');
  let seen = 0;
  for (const { index } of characters.segment(text)) {
    if (seen++ === count) return text.slice(0, index);
  }
  return text;
}
