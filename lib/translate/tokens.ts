export function weightedLength(text: string) {
  return text.length + 3 * text.replace(/[\u0020-\u007e\s]/g, '').length;
}

export function estimateTokens(text: string) {
  return Math.ceil(weightedLength(text) / 4);
}
