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
  const groups = new Map<Element | undefined, TextEdit[][]>();
  const edits: TextEdit[] = [];
  let previous: TextEdit[] | undefined;
  let parent: Element | undefined;
  for (const { node, wrappers, start = 0, end } of pieces) {
    if (!(node instanceof Text)) {
      previous = undefined;
      continue;
    }
    const group = wrappers.at(-1);
    if (!previous || group !== parent) {
      previous = [];
      const runs = groups.get(group) ?? [];
      runs.push(previous);
      groups.set(group, runs);
    }
    parent = group;
    const edit = { node, start, end: end ?? node.length, value: '' };
    previous.push(edit);
    edits.push(edit);
  }

  const parents: Element[] = [];
  const runs: { group: Element | undefined; text: string }[] = [
    { group: undefined, text: source.leading },
  ];
  for (const part of parts) {
    const last = runs.at(-1)!;
    if (part.kind === 'text') last.text += part.text;
    else {
      if (part.kind === 'open') parents.push(source.groups[part.id - 1]!);
      if (part.kind === 'close') parents.pop();
      runs.push({ group: parents.at(-1), text: '' });
    }
  }
  runs.at(-1)!.text += source.trailing;

  const indexed = new Map<Element | undefined, number>();
  let prefix = '';
  let last: TextEdit | undefined;
  for (const { group, text } of runs) {
    if (!text) continue;
    const slots = groups.get(group);
    if (!slots) {
      prefix += text;
      continue;
    }
    const index = indexed.get(group) ?? 0;
    const edit = slots[Math.min(index, slots.length - 1)]![0]!;
    edit.value += prefix + text;
    prefix = '';
    indexed.set(group, index + 1);
    last = edit;
  }
  if (prefix && edits.length) (last ?? edits[0]!).value += prefix;
  return edits;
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
