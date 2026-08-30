import { CONFIG_SIZE, READ_CHUNK_SIZE, decodeConfig, encodeConfig, type Config } from "./protocol";

const SYNC0 = 0x5a;
const SYNC1 = 0x4d;

const COMMAND_BEGIN = 1;
const COMMAND_CHUNK = 2;
const COMMAND_COMMIT = 3;
const COMMAND_RESET = 4;
const COMMAND_BT_CLEAR_ALL = 6;
const COMMAND_BT_SELECT_PROFILE = 7;

const TYPE_STATUS = 0x81;
const TYPE_CONFIG_CHUNK = 0x82;
const TYPE_REQUEST_CHUNK = 0x10;
const TYPE_REQUEST_STATUS = 0x11;

const STATUS_SAVED = 2;

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (const b of bytes) sum ^= b;
  return sum;
}

function buildFrame(type: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(5 + payload.length + 1);
  frame[0] = SYNC0;
  frame[1] = SYNC1;
  frame[2] = type;
  frame[3] = payload.length & 0xff;
  frame[4] = (payload.length >> 8) & 0xff;
  frame.set(payload, 5);
  frame[frame.length - 1] = checksum(frame.subarray(0, frame.length - 1));
  return frame;
}

/**
 * A wired alternative to MacroZDevice (bluetooth.ts) with the same public
 * shape (connect/read/save/reset/onDisconnect), so main.ts can use either
 * transport interchangeably. Talks to the board's USB CDC ACM serial port
 * using the small framed protocol implemented in src/macroz_usb.c.
 */
export class MacroZUsbDevice {
  private port?: SerialPort;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private rxBuffer: number[] = [];

  onDisconnect?: () => void;

  async connect(): Promise<Config> {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: 115200 });
    this.writer = this.port.writable!.getWriter();
    this.reader = this.port.readable!.getReader();
    this.pump().catch(() => this.onDisconnect?.());
    return this.read();
  }

  private async pump(): Promise<void> {
    if (!this.reader) return;
    for (;;) {
      const { value, done } = await this.reader.read();
      if (done) break;
      if (value) for (const b of value) this.rxBuffer.push(b);
    }
  }

  private tryParseFrame(): { type: number; payload: Uint8Array } | null {
    const buf = this.rxBuffer;
    while (buf.length >= 5) {
      if (buf[0]! !== SYNC0 || buf[1]! !== SYNC1) {
        buf.shift();
        continue;
      }
      const payloadLen = buf[3]! | (buf[4]! << 8);
      const total = 5 + payloadLen + 1;
      if (buf.length < total) return null;
      const frame = Uint8Array.from(buf.slice(0, total));
      const expected = checksum(frame.subarray(0, total - 1));
      if (frame[total - 1] !== expected) {
        buf.shift();
        continue;
      }
      buf.splice(0, total);
      return { type: frame[2]!, payload: frame.subarray(5, 5 + payloadLen) };
    }
    return null;
  }

  private async waitForFrame(type: number, timeoutMs = 3000): Promise<Uint8Array> {
    const start = Date.now();
    for (;;) {
      const frame = this.tryParseFrame();
      if (frame && frame.type === type) return frame.payload;
      if (frame) continue; // a different frame arrived first, keep waiting
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for pad response (type 0x${type.toString(16)}).`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  private async sendCommand(commandByte: number, extra: Uint8Array = new Uint8Array(0)): Promise<Uint8Array> {
    if (!this.writer) throw new Error("Pad is not connected.");
    const payload = new Uint8Array(1 + extra.length);
    payload[0] = commandByte;
    payload.set(extra, 1);
    await this.writer.write(buildFrame(commandByte, payload.subarray(1)));
    return this.waitForFrame(TYPE_STATUS);
  }

  async read(): Promise<Config> {
    if (!this.writer) throw new Error("Pad is not connected.");
    const bytes = new Uint8Array(CONFIG_SIZE);
    for (let offset = 0; offset < bytes.length; offset += READ_CHUNK_SIZE) {
      const offsetPayload = new Uint8Array(2);
      new DataView(offsetPayload.buffer).setUint16(0, offset, true);
      await this.writer.write(buildFrame(TYPE_REQUEST_CHUNK, offsetPayload));
      const chunk = await this.waitForFrame(TYPE_CONFIG_CHUNK);
      const expected = Math.min(READ_CHUNK_SIZE, bytes.length - offset);
      if (chunk.length !== expected) {
        throw new Error(`Expected ${expected} bytes at configuration offset ${offset}.`);
      }
      bytes.set(chunk, offset);
    }
    return decodeConfig(new DataView(bytes.buffer));
  }

  async save(config: Config): Promise<void> {
    if (!this.writer) throw new Error("Pad is not connected.");
    const bytes = encodeConfig(config);
    await this.sendCommand(COMMAND_BEGIN);
    for (let offset = 0; offset < bytes.length; offset += 16) {
      const data = bytes.slice(offset, offset + 16);
      const extra = new Uint8Array(2 + data.length);
      new DataView(extra.buffer).setUint16(0, offset, true);
      extra.set(data, 2);
      await this.sendCommand(COMMAND_CHUNK, extra);
    }
    const status = await this.sendCommand(COMMAND_COMMIT);
    if (status[0] !== STATUS_SAVED) {
      throw new Error(`Pad rejected the update (status ${status[0]}).`);
    }
  }

  async reset(): Promise<Config> {
    await this.sendCommand(COMMAND_RESET);
    return this.read();
  }

  /** Wipes all 5 stored Bluetooth pairings on the pad. Does not touch the
   * key/macro configuration. This is the intended way to do it - connected
   * over USB, so clearing bonds can't disconnect the session you're using
   * to trigger it, unlike doing this over Bluetooth itself. */
  async clearBluetoothBonds(): Promise<void> {
    await this.sendCommand(COMMAND_BT_CLEAR_ALL);
  }

  /** Switches the pad to Bluetooth profile `index` (0-4). If that profile
   * has never been paired, the pad starts advertising so a new host can
   * find it. If already paired, the pad reconnects to that host instead. */
  async selectBluetoothProfile(index: number): Promise<void> {
    await this.sendCommand(COMMAND_BT_SELECT_PROFILE, Uint8Array.of(index));
  }
}
