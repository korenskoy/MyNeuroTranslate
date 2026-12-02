import type { Piece, Segment } from './segmenter';
import { serialize } from './serialize';

const limit = 2000;
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

export function splitSegment(
  segment: Segment,
  sourceLength = serialize(segment).src.length,
): Segment[] {
  if (sourceLength <= limit) return [segment];

  const chunks: Segment[] = [];
  let line: Piece[] = [];
  function endLine() {
    if (!line.length) return;
    const current = { ...segment, pieces: line };
    if (serialize(current).src.length <= limit) chunks.push(current);
    else chunks.push(...splitLine(current));
    line = [];
  }
  for (const piece of segment.pieces) {
    line.push(piece);
    if (piece.node instanceof Element && piece.node.localName === 'br')
      endLine();
  }
  endLine();
  return chunks;
}

function splitLine(segment: Segment): Segment[] {
  const text = segment.pieces
    .map(({ node }) => (node instanceof Text ? node.data : '\ufffc'))
    .join('');
  const chunks: Segment[] = [];
  let pieces: Piece[] = [];
  let pieceIndex = 0;
  let offset = 0;
  let length = 0;

  function flush() {
    if (pieces.length) chunks.push({ ...segment, pieces });
    pieces = [];
    length = 0;
  }

  for (const { segment: sentence } of sentences.segment(text)) {
    if (length && length + sentence.length > limit) flush();
    let remaining = sentence.length;
    while (remaining) {
      const piece = segment.pieces[pieceIndex]!;
      const { node } = piece;
      const available = node instanceof Text ? node.length : 1;
      let count = Math.min(available - offset, remaining, limit - length);
      if (
        node instanceof Text &&
        count &&
        /[\uD800-\uDBFF]/.test(node.data[offset + count - 1]!) &&
        /[\uDC00-\uDFFF]/.test(node.data[offset + count] ?? '')
      )
        count--;
      if (count) {
        pieces.push(
          node instanceof Text
            ? { ...piece, start: offset, end: offset + count }
            : piece,
        );
        remaining -= count;
        length += count;
        offset += count;
      }
      if (offset === available) {
        pieceIndex++;
        offset = 0;
      } else if (length === limit || !count) flush();
    }
  }
  flush();
  return chunks;
}
