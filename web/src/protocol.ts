export const PROTOCOL_VERSION = 3;
export const LAYER_COUNT = 3;
export const KEY_COUNT = 9;
export const MACRO_COUNT = 6;
export const STEP_COUNT = 255;
export const READ_CHUNK_SIZE = 256;
export const LAYER_KEY_NONE = 0xff;
const HEADER_SIZE = 9;
const BINDING_SIZE = 8;
const STEP_SIZE = 6;
const MACRO_SIZE = 2 + STEP_COUNT * STEP_SIZE;
const BINDINGS_SIZE = LAYER_COUNT * KEY_COUNT * BINDING_SIZE;
const MACRO_OFFSET = HEADER_SIZE + BINDINGS_SIZE;
export const CONFIG_SIZE = MACRO_OFFSET + LAYER_COUNT * MACRO_COUNT * MACRO_SIZE;

export const SERVICE_UUID = "6d7f2f00-7b6b-4d9d-a862-8e6e4f4d5a10";
export const CONFIG_UUID = "6d7f2f01-7b6b-4d9d-a862-8e6e4f4d5a10";
export const CONTROL_UUID = "6d7f2f02-7b6b-4d9d-a862-8e6e4f4d5a10";
export const STATUS_UUID = "6d7f2f03-7b6b-4d9d-a862-8e6e4f4d5a10";

export type Action = {
  page: number;
  usage: number;
  modifiers: number;
};

export type Binding =
  | ({ kind: "key" } & Action)
  | { kind: "macro"; macroIndex: number };

export type MacroStep = Action & { delay: number };

export type Config = {
  bindings: Binding[][];
  macros: MacroStep[][][];
  layer2Key: number;
  layer3Key: number;
};

const defaultUsages = [0x68, 0x69, 0x6a, 0x6b, 0x6c, 0x6d, 0x6e, 0x6f, 0x70];

function emptyBindings(): Binding[] {
  return defaultUsages.map((usage) => ({
    kind: "key" as const,
    page: 0x07,
    usage,
    modifiers: 0,
  }));
}

export function defaultConfig(): Config {
  return {
    bindings: Array.from({ length: LAYER_COUNT }, () => emptyBindings()),
    macros: Array.from({ length: LAYER_COUNT }, () =>
      Array.from({ length: MACRO_COUNT }, () => []),
    ),
    layer2Key: LAYER_KEY_NONE,
    layer3Key: LAYER_KEY_NONE,
  };
}

export function encodeConfig(config: Config): Uint8Array {
  if (
    config.bindings.length !== LAYER_COUNT ||
    config.bindings.some((layer) => layer.length !== KEY_COUNT) ||
    config.macros.length !== LAYER_COUNT ||
    config.macros.some((layer) => layer.length !== MACRO_COUNT)
  ) {
    throw new Error("Configuration has the wrong number of layers, keys, or macro slots.");
  }
  if (
    config.layer2Key !== LAYER_KEY_NONE && (config.layer2Key < 0 || config.layer2Key >= KEY_COUNT) ||
    config.layer3Key !== LAYER_KEY_NONE && (config.layer3Key < 0 || config.layer3Key >= KEY_COUNT) ||
    config.layer2Key !== LAYER_KEY_NONE && config.layer2Key === config.layer3Key
  ) {
    throw new Error("Layer switch keys must be empty or two different macropad keys.");
  }

  const bytes = new Uint8Array(CONFIG_SIZE);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0x5a4d, true);
  bytes[2] = PROTOCOL_VERSION;
  bytes[3] = KEY_COUNT;
  bytes[4] = MACRO_COUNT;
  bytes[5] = STEP_COUNT;
  bytes[6] = LAYER_COUNT;
  bytes[7] = config.layer2Key;
  // layer3Key is stored in the first reserved binding byte for backward-safe alignment.
  // The firmware treats the first 8-byte header as: magic/version/counts/layer_count/layer2/layer3.
  // Keep the wire format explicit by writing it below and moving bindings to byte 9.
  bytes[7] = config.layer2Key;

  // The C struct header is 8 bytes; layer3Key occupies byte 8, so bindings start at 9.
  // Rebuild the exact byte layout used by firmware.
  const headerSize = 9;
  bytes[8] = config.layer3Key;
  let bindingOffset = headerSize;
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    for (let index = 0; index < KEY_COUNT; index++) {
      const binding = config.bindings[layer]![index]!;
      const offset = bindingOffset + (layer * KEY_COUNT + index) * BINDING_SIZE;
      if (binding.kind === "key") {
        bytes[offset] = 0;
        bytes[offset + 1] = binding.page;
        view.setUint16(offset + 2, binding.usage, true);
        bytes[offset + 4] = binding.modifiers;
      } else {
        bytes[offset] = 1;
        bytes[offset + 5] = binding.macroIndex;
      }
    }
  }

  let macroOffset = headerSize + BINDINGS_SIZE;
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    for (let macroIndex = 0; macroIndex < MACRO_COUNT; macroIndex++) {
      const steps = config.macros[layer]![macroIndex]!;
      if (steps.length > STEP_COUNT) throw new Error(`Macro ${macroIndex + 1} on layer ${layer + 1} is too long.`);
      const offset = macroOffset + (layer * MACRO_COUNT + macroIndex) * MACRO_SIZE;
      bytes[offset] = steps.length;
      steps.forEach((step, stepIndex) => {
        const stepOffset = offset + 2 + stepIndex * STEP_SIZE;
        bytes[stepOffset] = step.page;
        bytes[stepOffset + 1] = step.modifiers;
        view.setUint16(stepOffset + 2, step.usage, true);
        view.setUint16(stepOffset + 4, Math.min(5000, Math.max(0, step.delay)), true);
      });
    }
  }

  return bytes;
}

export function decodeConfig(value: DataView): Config {
  if (value.byteLength !== CONFIG_SIZE) throw new Error(`Expected ${CONFIG_SIZE} bytes from pad.`);
  if (
    value.getUint16(0, true) !== 0x5a4d ||
    value.getUint8(2) !== PROTOCOL_VERSION ||
    value.getUint8(3) !== KEY_COUNT ||
    value.getUint8(4) !== MACRO_COUNT ||
    value.getUint8(5) !== STEP_COUNT ||
    value.getUint8(6) !== LAYER_COUNT
  ) {
    throw new Error("The pad uses an incompatible configuration format.");
  }

  const layer2Key = value.getUint8(7);
  const layer3Key = value.getUint8(8);
  const bindings: Binding[][] = [];
  const bindingOffset = 9;
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const layerBindings: Binding[] = [];
    for (let index = 0; index < KEY_COUNT; index++) {
      const offset = bindingOffset + (layer * KEY_COUNT + index) * BINDING_SIZE;
      if (value.getUint8(offset) === 1) {
        layerBindings.push({ kind: "macro", macroIndex: value.getUint8(offset + 5) });
      } else {
        layerBindings.push({
          kind: "key",
          page: value.getUint8(offset + 1),
          usage: value.getUint16(offset + 2, true),
          modifiers: value.getUint8(offset + 4),
        });
      }
    }
    bindings.push(layerBindings);
  }

  const macros: MacroStep[][][] = [];
  const macroOffset = bindingOffset + BINDINGS_SIZE;
  for (let layer = 0; layer < LAYER_COUNT; layer++) {
    const layerMacros: MacroStep[][] = [];
    for (let macroIndex = 0; macroIndex < MACRO_COUNT; macroIndex++) {
      const offset = macroOffset + (layer * MACRO_COUNT + macroIndex) * MACRO_SIZE;
      const length = Math.min(value.getUint8(offset), STEP_COUNT);
      layerMacros.push(Array.from({ length }, (_, stepIndex) => {
        const stepOffset = offset + 2 + stepIndex * STEP_SIZE;
        return {
          page: value.getUint8(stepOffset),
          modifiers: value.getUint8(stepOffset + 1),
          usage: value.getUint16(stepOffset + 2, true),
          delay: value.getUint16(stepOffset + 4, true),
        };
      }));
    }
    macros.push(layerMacros);
  }

  return { bindings, macros, layer2Key, layer3Key };
}
