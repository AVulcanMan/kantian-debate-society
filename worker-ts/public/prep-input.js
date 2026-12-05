export function prepInput(kind, text, count, format = '') {
  const input = { n: Number(count) };
  if (kind === 'ld_framework' || kind === 'pf_brief') input.resolution = text.trim();
  else input.theme = text.trim();
  if ((kind === 'round_set' || kind === 'motion') && format) input.format = format;
  return input;
}
