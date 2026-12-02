export class BatchParser {
  private buffer = '';
  private offset = 0;
  private id: string | undefined;

  *push(chunk: string): Generator<{ id: string; text: string }> {
    this.buffer += chunk;
    const tag = /<s\s+id\s*=\s*["'](\d+)["']\s*>|<\/s\s*>/g;
    tag.lastIndex = this.offset;
    let match: RegExpExecArray | null;
    let consumed = this.offset;
    while ((match = tag.exec(this.buffer))) {
      if (match[1] !== undefined) {
        this.id = match[1];
        this.buffer = this.buffer.slice(tag.lastIndex);
      } else if (this.id !== undefined) {
        const segment = {
          id: this.id,
          text: this.buffer.slice(0, match.index),
        };
        this.id = undefined;
        this.buffer = this.buffer.slice(tag.lastIndex);
        yield segment;
      } else {
        consumed = tag.lastIndex;
        continue;
      }
      consumed = tag.lastIndex = 0;
    }
    // A split opening or closing tag always starts at the last incomplete '<'.
    const lastOpen = this.buffer.lastIndexOf('<');
    this.offset = lastOpen >= consumed ? lastOpen : this.buffer.length;
    if (this.id === undefined) {
      this.buffer = this.buffer.slice(this.offset);
      this.offset = 0;
    }
  }
}
