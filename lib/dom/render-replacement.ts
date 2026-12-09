import type { Piece } from './segmenter';
import type { Part, Serialized } from './serialize';

export type TextEdit = {
  node: Text;
  start: number;
  end: number;
  value: string;
};

export function replacement(
  pieces: Piece[],
  source: Serialized,
  parts: Part[],
): TextEdit[] {
  const runs = [''];
  for (const part of parts) {
    if (part.kind === 'text') runs[runs.length - 1] += part.text;
    else runs.push('');
  }
  // Match text by the gap between markers, including empty gaps.
  const first = source.slots[0]!;
  const last = source.slots.at(-1)!;
  runs[first] = source.leading + runs[first];
  runs[last] += source.trailing;
  return pieces.flatMap(({ node, start = 0, end }, index) => {
    if (!(node instanceof Text)) return [];
    const slot = source.slots[index]!;
    const value = runs[slot] ?? '';
    runs[slot] = '';
    return [{ node, start, end: end ?? node.length, value }];
  });
}

export function trackTextWrites() {
  const own = new WeakMap<Text, { original: string; written: string }>();

  return {
    original(node: Text) {
      const previous = own.get(node);
      return previous && previous.written === node.data
        ? previous.original
        : node.data;
    },
    isOwn(node: Text) {
      return own.get(node)?.written === node.data;
    },
    write(node: Text, written: string) {
      if (node.data === written) return;
      const previous = own.get(node);
      const original =
        previous?.written === node.data ? previous.original : node.data;
      own.set(node, { original, written });
      node.data = written;
    },
    restore(node: Text) {
      const previous = own.get(node);
      if (
        previous &&
        previous.written === node.data &&
        previous.original !== node.data
      ) {
        own.set(node, {
          original: previous.original,
          written: previous.original,
        });
        node.data = previous.original;
      }
    },
  };
}
