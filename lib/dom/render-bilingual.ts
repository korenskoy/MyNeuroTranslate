import { insideControl, skipElement } from './segmenter';
import type { Part, Serialized } from './serialize';

function executableLink(value: string, base: string) {
  try {
    return new URL(value, base).protocol === 'javascript:';
  } catch {
    return false;
  }
}

function copy(inert: Document, source: Element, deep: boolean): Element {
  const clone = inert.importNode(source, deep);
  for (const element of [clone, ...clone.querySelectorAll('*')]) {
    if (
      element !== clone &&
      (skipElement(element) ||
        insideControl(element) ||
        element.localName.includes('-') ||
        element.hasAttribute('is'))
    ) {
      element.remove();
      continue;
    }
    for (const { name, value } of Array.from(element.attributes)) {
      if (
        name === 'id' ||
        name === 'ping' ||
        name.startsWith('on') ||
        (name === 'href' && executableLink(value, source.baseURI))
      )
        element.removeAttribute(name);
    }
  }
  return clone;
}

export function renderBilingual(
  document: Document,
  source: Serialized,
  parts: Part[],
  target: string,
  style: string,
  plain = false,
) {
  const translation = document.createElement('mnt-t');
  translation.lang = target;
  translation.dir = 'auto';
  translation.dataset.mntStyle = style;
  if (plain) translation.dataset.mntPlain = '';
  const parents: Element[] = [translation];
  const inert = document.createElement('template').content.ownerDocument;
  if (source.leading)
    translation.append(document.createTextNode(source.leading));
  for (const part of parts) {
    const parent = parents.at(-1)!;
    if (part.kind === 'text') parent.append(document.createTextNode(part.text));
    else if (part.kind === 'close') parents.pop();
    else {
      const element =
        part.kind === 'open'
          ? source.groups[part.id - 1]
          : source.atoms[part.id - 1];
      const clone = copy(inert, element!, part.kind === 'atom');
      parent.append(clone);
      if (part.kind === 'open') parents.push(clone);
    }
  }
  if (source.trailing)
    translation.append(document.createTextNode(source.trailing));
  return translation;
}

export function styleShadowTranslation(node: HTMLElement, style: string) {
  node.style.display = 'block';
  node.style.marginBlockStart = '0.25em';
  if (style === 'muted') node.style.opacity = '0.75';
  if (style === 'border') {
    node.style.borderInlineStart =
      '2px solid color-mix(in srgb, currentColor 30%, transparent)';
    node.style.paddingInlineStart = '0.6em';
  }
}
