import { endianness } from 'node:os';

const endian = endianness();
const maxMessage = 1024 * 1024;

function send(message) {
  const body = Buffer.from(JSON.stringify(message));
  const header = Buffer.alloc(4);
  header[`writeUInt32${endian}`](body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

let pending = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 4) {
    const size = pending[`readUInt32${endian}`](0);
    if (size > maxMessage) throw new Error('Invalid frame length');
    if (pending.length < size + 4) break;
    const { value } = JSON.parse(pending.subarray(4, size + 4).toString());
    pending = pending.subarray(size + 4);
    send({ type: 'echo', value });
    for (const chunk of ['one', 'two', 'three']) send({ type: 'delta', chunk });
    send({ type: 'done' });
  }
}
