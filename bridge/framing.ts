import { endianness } from 'node:os';
import type { NativeResponse } from '../lib/messaging/native.ts';

export const maxFrameBytes = 1024 * 1024;
const little = endianness() === 'LE';
const utf8 = new TextDecoder('utf-8', { fatal: true });

export function encodeFrame(value: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (body.length > maxFrameBytes) throw new RangeError('Frame too large');
  const header = Buffer.alloc(4);
  if (little) header.writeUInt32LE(body.length);
  else header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

export function* encodeResponse(value: NativeResponse): Generator<Buffer> {
  if (value.type === 'delta' && value.text.length > 128 * 1024) {
    const size = 128 * 1024;
    for (let start = 0; start < value.text.length;) {
      let end = start + size;
      // Keep a Unicode surrogate pair in the same message.
      const last = value.text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end++;
      yield encodeFrame({ ...value, text: value.text.slice(start, end) });
      start = end;
    }
    return;
  }
  yield encodeFrame(value);
}

export async function* decodeFrames(
  chunks: AsyncIterable<Buffer>,
): AsyncGenerator<unknown> {
  const header = Buffer.alloc(4);
  let body: Buffer | undefined;
  let offset = 0;
  for await (const chunk of chunks) {
    let cursor = 0;
    while (cursor < chunk.length) {
      const target = body ?? header;
      const copied = chunk.copy(
        target,
        offset,
        cursor,
        cursor + target.length - offset,
      );
      cursor += copied;
      offset += copied;
      if (offset !== target.length) continue;
      offset = 0;
      if (body) {
        yield JSON.parse(utf8.decode(body));
        body = undefined;
      } else {
        const length = little ? header.readUInt32LE() : header.readUInt32BE();
        if (!length || length > maxFrameBytes)
          throw new RangeError('Invalid frame size');
        body = Buffer.allocUnsafe(length);
      }
    }
  }
  if (offset || body) throw new Error('Truncated frame');
}
