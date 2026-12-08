import { createHash } from 'node:crypto';

export type Kind = 'invalid' | 'limit' | 'conflict' | 'missing' | 'denied';

export class CueError extends Error {
  constructor(readonly kind: Kind, message: string, readonly offset?: number) {
    super(message);
    this.name = 'CueError';
  }
}

export function natural(value: unknown, label: string, maximum: number, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new CueError('invalid', `${label} is outside the permitted integer range`);
  }
  return value;
}

export function code(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(value)) {
    throw new CueError('invalid', `${label} must be a lower-case identifier`);
  }
  return value;
}

export function hash(bytes: Uint8Array | string): Buffer {
  return createHash('sha256').update(bytes).digest();
}

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });

export class Cursor {
  private next = 0;

  constructor(private readonly data: Buffer, readonly origin = 0) {}

  get remaining(): number {
    return this.data.length - this.next;
  }

  get position(): number {
    return this.origin + this.next;
  }

  take(size: number): Buffer {
    if (!Number.isSafeInteger(size) || size < 0 || this.remaining < size) {
      throw new CueError('invalid', 'truncated field', this.position);
    }
    const from = this.next;
    this.next += size;
    return this.data.subarray(from, this.next);
  }

  u8(): number {
    return this.take(1).readUInt8();
  }

  u16(): number {
    return this.take(2).readUInt16BE();
  }

  u24(): number {
    return this.take(3).readUIntBE(0, 3);
  }

  u32(): number {
    return this.take(4).readUInt32BE();
  }

  id(label: string): string {
    const position = this.position;
    const size = this.u8();
    const bytes = this.take(size);
    let value: string;
    try {
      value = decoder.decode(bytes);
    } catch {
      throw new CueError('invalid', `invalid UTF-8 in ${label}`, position);
    }
    return code(value, label);
  }

  sub(size: number): Cursor {
    const position = this.position;
    return new Cursor(this.take(size), position);
  }

  end(): void {
    if (this.remaining) {
      throw new CueError('invalid', 'unexpected trailing bytes', this.position);
    }
  }
}

export class Encoder {
  private readonly blocks: Buffer[] = [];

  u8(value: number): void {
    this.blocks.push(Buffer.of(natural(value, 'byte', 0xff)));
  }

  u16(value: number): void {
    const data = Buffer.alloc(2);
    data.writeUInt16BE(natural(value, 'u16', 0xffff));
    this.blocks.push(data);
  }

  u24(value: number): void {
    const data = Buffer.alloc(3);
    data.writeUIntBE(natural(value, 'u24', 0xffffff), 0, 3);
    this.blocks.push(data);
  }

  u32(value: number): void {
    const data = Buffer.alloc(4);
    data.writeUInt32BE(natural(value, 'u32', 0xffffffff));
    this.blocks.push(data);
  }

  id(value: string, label: string): void {
    const data = Buffer.from(code(value, label), 'utf8');
    this.u8(data.length);
    this.blocks.push(data);
  }

  put(data: Buffer): void {
    this.blocks.push(data);
  }

  build(): Buffer {
    return Buffer.concat(this.blocks);
  }
}

export class Bits {
  private bit = 0;

  constructor(private readonly data: Buffer, private readonly origin: number) {}

  read(width: number): number {
    if (this.bit + width > this.data.length * 8) {
      throw new CueError('invalid', 'truncated packed run', this.origin + (this.bit >> 3));
    }
    let value = 0;
    while (width-- > 0) {
      const bit = this.bit++;
      value = (value << 1) | ((this.data[bit >> 3] >> (7 - (bit & 7))) & 1);
    }
    return value;
  }

  end(): void {
    const padding = this.data.length * 8 - this.bit;
    if (padding >= 8 || this.read(padding) !== 0) {
      throw new CueError('invalid', 'unexpected packed padding', this.origin + (this.bit >> 3));
    }
  }
}

export class BitEncoder {
  private readonly bytes: number[] = [];
  private offset = 0;
  private value = 0;

  write(value: number, width: number): void {
    natural(value, 'bit field', (1 << width) - 1);
    for (let bit = width - 1; bit >= 0; bit -= 1) {
      this.value = (this.value << 1) | ((value >> bit) & 1);
      this.offset += 1;
      if (this.offset === 8) {
        this.bytes.push(this.value);
        this.offset = 0;
        this.value = 0;
      }
    }
  }

  build(): Buffer {
    return Buffer.from(this.offset
      ? [...this.bytes, this.value << (8 - this.offset)]
      : this.bytes);
  }
}
