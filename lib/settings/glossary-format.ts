import type { GlossaryEntry } from './types';

type Entry = Omit<GlossaryEntry, 'id'>;
const fields = ['term', 'translation', 'targetLang', 'caseSensitive'] as const;

export function glossaryEntry(value: unknown): Entry {
  if (!value || typeof value !== 'object')
    throw new Error('Expected glossary entry');
  const { term, translation, targetLang, caseSensitive } = value as Record<
    string,
    unknown
  >;
  if (
    typeof term !== 'string' ||
    !term.trim() ||
    (translation !== undefined && typeof translation !== 'string') ||
    (targetLang !== undefined && typeof targetLang !== 'string') ||
    typeof caseSensitive !== 'boolean'
  )
    throw new Error('Invalid glossary entry');
  const translated = translation?.trim() || undefined;
  const language = targetLang?.trim();
  if (translated && !language) throw new Error('Expected target language');
  return {
    term: term.trim(),
    translation: translated,
    targetLang: language ? new Intl.Locale(language).baseName : undefined,
    caseSensitive,
  };
}

function readCsv(text: string) {
  const row: string[] = [];
  const rows: string[][] = [];
  const cell = /(?:"((?:[^"]|"")*)"|([^"\r\n,]*))([,\r\n]|$)/y;
  let index = 0;
  while (index < text.length || row.length) {
    cell.lastIndex = index;
    const match = cell.exec(text);
    if (!match) throw new Error('Invalid CSV cell');
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]!);
    index = cell.lastIndex;
    if (match[3] === ',') continue;
    if (match[3] === '\r' && text[index] === '\n') index++;
    if (row.length !== 1 || row[0]) rows.push(row.splice(0));
    else row.length = 0;
  }
  return rows;
}

export function parseGlossary(text: string, format: 'csv' | 'json'): Entry[] {
  const source = text.replace(/^\uFEFF/, '');
  if (format === 'json') {
    const entries: unknown = JSON.parse(source);
    if (!Array.isArray(entries)) throw new Error('Expected JSON array');
    return entries.map(glossaryEntry);
  }
  const [header, ...rows] = readCsv(source);
  if (
    !header ||
    header.length !== fields.length ||
    !fields.every((field) => header.includes(field))
  )
    throw new Error('Invalid CSV columns');
  return rows.map((row) => {
    if (row.length !== fields.length) throw new Error('Invalid CSV row');
    const entry = Object.fromEntries(
      header.map((key, index) => [key, row[index]!]),
    );
    if (entry.caseSensitive !== 'true' && entry.caseSensitive !== 'false')
      throw new Error('Invalid CSV case sensitivity');
    return glossaryEntry({
      ...entry,
      caseSensitive: entry.caseSensitive === 'true',
    });
  });
}

export function exportGlossary(
  entries: GlossaryEntry[],
  format: 'csv' | 'json',
) {
  if (format === 'json')
    return JSON.stringify(entries.map(glossaryEntry), null, 2) + '\n';
  return (
    [
      fields.join(','),
      ...entries.map((entry) =>
        fields
          .map(
            (field) =>
              '"' + String(entry[field] ?? '').replaceAll('"', '""') + '"',
          )
          .join(','),
      ),
    ].join('\r\n') + '\r\n'
  );
}
