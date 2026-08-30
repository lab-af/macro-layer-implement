import "./style.css";
import { MacroZDevice } from "./bluetooth";
import { MacroZUsbDevice } from "./usb";

/** Either transport exposes this same shape, so the rest of the app doesn't
 * need to care which one is active. */
type MacroZTransport = MacroZDevice | MacroZUsbDevice;
import { KEY_CATALOG, MODIFIERS, actionId, findAction } from "./keys";
import { renderKeyboardPicker } from "./keyboard-picker";
import { modifierBitForCode, usageForCode } from "./key-codes";
import { tryLockKeyboardForRecording, unlockKeyboardAfterRecording } from "./keyboard-lock";
import { LAYER_COUNT, LAYER_KEY_NONE, MACRO_COUNT, STEP_COUNT, defaultConfig, type Action, type Config } from "./protocol";

const required = <T extends Element>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
};

const pad = required<HTMLDivElement>("#pad");
const heading = required<HTMLHeadingElement>("#editor-heading");
const selectionLabel = required<HTMLSpanElement>("#selection-label");
const layerSelect = required<HTMLSelectElement>("#layer-select");
const layer2KeySelect = required<HTMLSelectElement>("#layer2-key");
const layer3KeySelect = required<HTMLSelectElement>("#layer3-key");
const keyEditor = required<HTMLDivElement>("#key-editor");
const macroEditor = required<HTMLDivElement>("#macro-editor");
const modeKey = required<HTMLButtonElement>("#mode-key");
const modeMacro = required<HTMLButtonElement>("#mode-macro");
const keyAction = required<HTMLSelectElement>("#key-action");
const keyPicker = required<HTMLDivElement>("#key-picker");
const keyModifiers = required<HTMLDivElement>("#key-modifiers");
const macroSlot = required<HTMLSelectElement>("#macro-slot");
const macroSteps = required<HTMLDivElement>("#macro-steps");
const addStep = required<HTMLButtonElement>("#add-step");
const recordButton = required<HTMLButtonElement>("#record-steps");
const connectButton = required<HTMLButtonElement>("#connect");
const connectUsbButton = required<HTMLButtonElement>("#connect-usb");
const saveButton = required<HTMLButtonElement>("#save");
const resetButton = required<HTMLButtonElement>("#reset");
const resetBluetoothButton = required<HTMLButtonElement>("#reset-bluetooth");
const btProfiles = required<HTMLDivElement>("#bt-profiles");
const message = required<HTMLDivElement>("#message");
const connectionLabel = required<HTMLSpanElement>("#connection-label");
const connectionLight = required<HTMLSpanElement>("#connection-light");

let config: Config = defaultConfig();
let selectedKey = 0;
let selectedLayer = 0;
let connected = false;
let device: MacroZTransport = new MacroZDevice();

function attachDisconnectHandler(target: MacroZTransport): void {
  target.onDisconnect = () => {
    setConnected(false);
    setMessage("Pad disconnected. Your current edits are still here.", true);
  };
}
attachDisconnectHandler(device);

function setMessage(text: string, error = false): void {
  message.textContent = text;
  message.classList.toggle("error", error);
}

function actionOptions(selected: Action): HTMLOptGroupElement[] {
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const action of KEY_CATALOG) {
    let group = groups.get(action.group);
    if (!group) {
      group = document.createElement("optgroup");
      group.label = action.group;
      groups.set(action.group, group);
    }
    const option = document.createElement("option");
    option.value = actionId(action.page, action.usage);
    option.textContent = action.label;
    option.selected = action.page === selected.page && action.usage === selected.usage;
    group.append(option);
  }
  return [...groups.values()];
}

function selectedBinding() {
  return config.bindings[selectedLayer]![selectedKey]!;
}

function bindingLabel(index: number): string {
  if (index === config.layer2Key) return "L2 HOLD";
  if (index === config.layer3Key) return "L3 HOLD";
  const binding = config.bindings[selectedLayer]![index]!;
  if (binding.kind === "macro") return `M${binding.macroIndex + 1}`;
  const action = findAction(binding.page, binding.usage);
  const mods = MODIFIERS.filter((modifier) => binding.modifiers & modifier.bit).map((modifier) => modifier.label[0]);
  return mods.length ? `${mods.join("")}+${action.label}` : action.label;
}

function renderPad(): void {
  pad.replaceChildren();
  config.bindings[selectedLayer]!.forEach((binding, index) => {
    const button = document.createElement("button");
    button.className = "pad-key";
    if (index === selectedKey) button.classList.add("selected");
    if (binding.kind === "macro") button.classList.add("has-macro");
    button.setAttribute("aria-label", `Key ${index + 1}: ${bindingLabel(index)}`);
    button.innerHTML = `<span class="key-index">${String(index + 1).padStart(2, "0")}</span><span class="key-label"></span>`;
    button.querySelector(".key-label")!.textContent = bindingLabel(index);
    button.addEventListener("click", () => {
      if (recording) stopRecording();
      selectedKey = index;
      render();
    });
    pad.append(button);
  });
}

// The pad doesn't currently report which Bluetooth profile is active, so
// this is purely an optimistic local highlight - the last profile *you*
// selected in this session, not a confirmed read from the device. It
// resets on reconnect since we have no way to ask the pad for the real
// answer without extending the status protocol.
let lastSelectedProfile: number | null = null;

function renderBtProfiles(): void {
  btProfiles.replaceChildren();
  for (let i = 0; i < 5; i++) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bt-profile";
    if (i === lastSelectedProfile) button.classList.add("active");
    button.disabled = !connected;
    button.innerHTML = `<span class="bt-profile-number">${i + 1}</span>`;
    button.setAttribute("aria-label", `Switch to Bluetooth profile ${i + 1}`);
    button.addEventListener("click", async () => {
      try {
        await device.selectBluetoothProfile(i);
        lastSelectedProfile = i;
        setMessage(`Switched to profile ${i + 1}. Pair a new device now if this slot is empty, or it'll reconnect to whichever device it's already paired with.`);
        renderBtProfiles();
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not switch profile.", true);
      }
    });
    btProfiles.append(button);
  }
}

function renderModifiers(container: HTMLElement, modifiers: number, onChange: (value: number) => void): void {
  container.replaceChildren();
  for (const modifier of MODIFIERS) {
    const label = document.createElement("label");
    label.className = "modifier";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(modifiers & modifier.bit);
    checkbox.addEventListener("change", () => {
      const next = checkbox.checked ? modifiers | modifier.bit : modifiers & ~modifier.bit;
      onChange(next);
    });
    label.append(checkbox, document.createTextNode(modifier.label));
    container.append(label);
  }
}

function renderKeyEditor(): void {
  const binding = selectedBinding();
  if (binding.kind !== "key") return;
  keyAction.replaceChildren(...actionOptions(binding));
  renderKeyboardPicker(keyPicker, { page: binding.page, usage: binding.usage }, (action) => {
    config.bindings[selectedLayer]![selectedKey] = { ...binding, ...action };
    render();
  });
  renderModifiers(keyModifiers, binding.modifiers, (modifiers) => {
    config.bindings[selectedLayer]![selectedKey] = { ...binding, modifiers };
    render();
  });
}

function parseAction(value: string): Pick<Action, "page" | "usage"> {
  const [page, usage] = value.split(":").map(Number);
  return { page: page!, usage: usage! };
}

function renderMacroEditor(): void {
  const binding = selectedBinding();
  if (binding.kind !== "macro") return;
  macroSlot.replaceChildren(
    ...Array.from({ length: MACRO_COUNT }, (_, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `M${index + 1} · ${config.macros[selectedLayer]![index]!.length} step${config.macros[selectedLayer]![index]!.length === 1 ? "" : "s"}`;
      option.selected = binding.macroIndex === index;
      return option;
    }),
  );

  const steps = config.macros[selectedLayer]![binding.macroIndex]!;
  macroSteps.replaceChildren();
  if (!steps.length) {
    const empty = document.createElement("div");
    empty.className = "empty-macro";
    empty.textContent = "This macro is empty. Add its first action below.";
    macroSteps.append(empty);
  }

  steps.forEach((step, index) => {
    const row = document.createElement("div");
    row.className = "macro-step";
    const number = document.createElement("span");
    number.className = "step-number";
    number.textContent = String(index + 1).padStart(2, "0");
    const controls = document.createElement("div");
    controls.className = "step-controls";
    const select = document.createElement("select");
    select.className = "select step-select";
    select.append(...actionOptions(step));
    select.addEventListener("change", () => {
      Object.assign(step, parseAction(select.value));
      render();
    });
    const modifierContainer = document.createElement("div");
    modifierContainer.className = "modifier-grid mini";
    renderModifiers(modifierContainer, step.modifiers, (modifiers) => {
      step.modifiers = modifiers;
      render();
    });
    controls.append(select, modifierContainer);
    const delay = document.createElement("label");
    delay.className = "delay-input";
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.max = "5000";
    input.step = "10";
    input.value = String(step.delay);
    input.addEventListener("change", () => {
      step.delay = Math.min(5000, Math.max(0, Number(input.value) || 0));
      input.value = String(step.delay);
    });
    delay.append(input, document.createTextNode("ms"));
    const remove = document.createElement("button");
    remove.className = "remove-step";
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove step ${index + 1}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      steps.splice(index, 1);
      render();
    });
    row.append(number, controls, delay, remove);
    macroSteps.append(row);
  });
  addStep.disabled = steps.length >= STEP_COUNT;
}

function renderLayerControls(): void {
  layerSelect.replaceChildren(...Array.from({ length: LAYER_COUNT }, (_, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = `Layer ${index + 1}${index === 0 ? " · Default" : ""}`;
    option.selected = selectedLayer === index;
    return option;
  }));

  const makeKeyOptions = (selected: number): HTMLOptionElement[] => {
    const none = document.createElement("option");
    none.value = String(LAYER_KEY_NONE);
    none.textContent = "Not assigned";
    none.selected = selected === LAYER_KEY_NONE;
    const keys = Array.from({ length: 9 }, (_, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `Key ${String(index + 1).padStart(2, "0")}`;
      option.selected = selected === index;
      return option;
    });
    return [none, ...keys];
  };
  layer2KeySelect.replaceChildren(...makeKeyOptions(config.layer2Key));
  layer3KeySelect.replaceChildren(...makeKeyOptions(config.layer3Key));
}

function render(): void {
  const binding = selectedBinding();
  const keyNumber = String(selectedKey + 1).padStart(2, "0");
  heading.textContent = `Layer ${selectedLayer + 1} · Key ${keyNumber}`;
  selectionLabel.textContent = `Layer ${selectedLayer + 1} · Key ${keyNumber} selected`;
  layerSelect.value = String(selectedLayer);
  const isMacro = binding.kind === "macro";
  modeKey.classList.toggle("active", !isMacro);
  modeMacro.classList.toggle("active", isMacro);
  keyEditor.classList.toggle("hidden", isMacro);
  macroEditor.classList.toggle("hidden", !isMacro);
  renderLayerControls();
  renderPad();
  if (isMacro) renderMacroEditor(); else renderKeyEditor();
}

function setConnected(value: boolean): void {
  connected = value;
  saveButton.disabled = !value;
  resetButton.disabled = !value;
  resetBluetoothButton.disabled = !value;
  connectionLight.classList.toggle("online", value);
  connectionLabel.textContent = value ? "Labib Macropad connected" : "Offline editor";
  connectButton.textContent = value ? "Reconnect" : "Connect pad";
  lastSelectedProfile = null;
  renderBtProfiles();
}

layerSelect.addEventListener("change", () => {
  if (recording) stopRecording();
  selectedLayer = Number(layerSelect.value);
  selectedKey = Math.min(selectedKey, 8);
  render();
});

function updateLayerSwitch(which: 2 | 3, value: number): void {
  const other = which === 2 ? config.layer3Key : config.layer2Key;
  if (value !== LAYER_KEY_NONE && value === other) {
    setMessage("Layer 2 and Layer 3 switch keys must be different.", true);
    renderLayerControls();
    return;
  }
  if (which === 2) config.layer2Key = value;
  else config.layer3Key = value;
  render();
}

layer2KeySelect.addEventListener("change", () => updateLayerSwitch(2, Number(layer2KeySelect.value)));
layer3KeySelect.addEventListener("change", () => updateLayerSwitch(3, Number(layer3KeySelect.value)));

modeKey.addEventListener("click", () => {
  const current = selectedBinding();
  if (current.kind === "macro") {
    config.bindings[selectedLayer]![selectedKey] = { kind: "key", page: 0x07, usage: 0x04, modifiers: 0 };
    render();
  }
});

modeMacro.addEventListener("click", () => {
  if (selectedBinding().kind !== "macro") {
    config.bindings[selectedLayer]![selectedKey] = { kind: "macro", macroIndex: 0 };
    render();
  }
});

keyAction.addEventListener("change", () => {
  const binding = selectedBinding();
  if (binding.kind === "key") config.bindings[selectedLayer]![selectedKey] = { ...binding, ...parseAction(keyAction.value) };
  render();
});

macroSlot.addEventListener("change", () => {
  config.bindings[selectedLayer]![selectedKey] = { kind: "macro", macroIndex: Number(macroSlot.value) };
  render();
});

addStep.addEventListener("click", () => {
  const binding = selectedBinding();
  if (binding.kind !== "macro") return;
  const steps = config.macros[selectedLayer]![binding.macroIndex]!;
  if (steps.length < STEP_COUNT) steps.push({ page: 0x07, usage: 0x04, modifiers: 0, delay: 50 });
  render();
});

/* --- Keystroke recording: build a macro by physically pressing keys ------- */

let recording = false;
let heldModifiers = 0;
let lastStepAt = 0;

function stepFromDelay(): number {
  // Delay this app stores on a step is applied by the firmware *after*
  // that step's release, before the next step begins - so we time it from
  // when the previous physical keypress happened to when this one did.
  const now = performance.now();
  const delay = lastStepAt === 0 ? 50 : Math.min(2000, Math.max(0, Math.round(now - lastStepAt)));
  lastStepAt = now;
  return delay;
}

function handleRecordKeydown(event: KeyboardEvent): void {
  const modBit = modifierBitForCode(event.code);
  if (modBit !== null) {
    heldModifiers |= modBit;
    event.preventDefault();
    return;
  }

  if (event.repeat) {
    event.preventDefault();
    return;
  }

  const usage = usageForCode(event.code);
  if (usage === null) return; // key not in our HID catalog, ignore silently

  event.preventDefault();

  const binding = selectedBinding();
  if (binding.kind !== "macro") return;
  const steps = config.macros[selectedLayer]![binding.macroIndex]!;
  if (steps.length >= STEP_COUNT) {
    stopRecording();
    setMessage(`Macro is full (${STEP_COUNT} steps) - recording stopped.`, true);
    return;
  }

  steps.push({ page: 0x07, usage, modifiers: heldModifiers, delay: stepFromDelay() });
  render();
  // render() rebuilds the step list from scratch, so re-focus is unnecessary -
  // recording continues via the still-attached document listeners below.
}

function handleRecordKeyup(event: KeyboardEvent): void {
  const modBit = modifierBitForCode(event.code);
  if (modBit !== null) {
    heldModifiers &= ~modBit;
    event.preventDefault();
  }
}

async function startRecording(): Promise<void> {
  const binding = selectedBinding();
  if (binding.kind !== "macro") return;
  recording = true;
  heldModifiers = 0;
  lastStepAt = 0;
  recordButton.textContent = "■ Stop recording";
  recordButton.classList.add("recording");
  addStep.disabled = true;
  document.addEventListener("keydown", handleRecordKeydown, true);
  document.addEventListener("keyup", handleRecordKeyup, true);

  const locked = await tryLockKeyboardForRecording();
  if (locked) {
    setMessage("Recording (full keyboard access) - Windows-key shortcuts like Win+Shift+S can be captured. Press Esc-hold or click Stop when done.");
  } else {
    setMessage("Recording - press the keys you want, then click Stop. Windows-key shortcuts may not be captured in this browser; use Chrome or Edge for full capture.");
  }
}

function stopRecording(): void {
  recording = false;
  recordButton.textContent = "● Record keystrokes";
  recordButton.classList.remove("recording");
  addStep.disabled = selectedMacroSteps().length >= STEP_COUNT;
  document.removeEventListener("keydown", handleRecordKeydown, true);
  document.removeEventListener("keyup", handleRecordKeyup, true);
  unlockKeyboardAfterRecording();
}

function selectedMacroSteps(): Action[] {
  const binding = selectedBinding();
  return binding.kind === "macro" ? config.macros[selectedLayer]![binding.macroIndex]! : [];
}

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && recording) {
    stopRecording();
    setMessage("Recording stopped (fullscreen exited).");
  }
});

recordButton.addEventListener("click", () => {
  if (recording) {
    stopRecording();
  } else {
    startRecording().catch(() => stopRecording());
  }
});

connectButton.addEventListener("click", async () => {
  connectButton.disabled = true;
  connectUsbButton.disabled = true;
  setMessage("Waiting for a Bluetooth device…");
  try {
    device = new MacroZDevice();
    attachDisconnectHandler(device);
    config = await device.connect();
    setConnected(true);
    setMessage("Configuration read from the pad.");
    render();
  } catch (error) {
    setConnected(false);
    setMessage(error instanceof Error ? error.message : "Could not connect.", true);
  } finally {
    connectButton.disabled = false;
    connectUsbButton.disabled = false;
  }
});

connectUsbButton.addEventListener("click", async () => {
  connectButton.disabled = true;
  connectUsbButton.disabled = true;
  setMessage("Waiting for a USB device…");
  try {
    device = new MacroZUsbDevice();
    attachDisconnectHandler(device);
    config = await device.connect();
    setConnected(true);
    setMessage("Configuration read from the pad.");
    render();
  } catch (error) {
    setConnected(false);
    setMessage(error instanceof Error ? error.message : "Could not connect.", true);
  } finally {
    connectButton.disabled = false;
    connectUsbButton.disabled = false;
  }
});

saveButton.addEventListener("click", async () => {
  saveButton.disabled = true;
  setMessage("Writing configuration…");
  try {
    await device.save(config);
    setMessage("Saved. The new layout is active now.");
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Save failed.", true);
  } finally {
    saveButton.disabled = !connected;
  }
});

resetButton.addEventListener("click", async () => {
  if (!window.confirm("Restore the pad's default numpad layout and clear assignments?")) return;
  try {
    config = await device.reset();
    setMessage("Factory layout restored.");
    render();
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Reset failed.", true);
  }
});

resetBluetoothButton.addEventListener("click", async () => {
  const isUsb = device instanceof MacroZUsbDevice;
  const warning = isUsb
    ? "Clear all 5 stored Bluetooth pairings? You'll need to pair again on any host."
    : "Clear all 5 stored Bluetooth pairings? This will disconnect this Bluetooth session immediately, since it clears the bond you're currently using - connect via USB first if you want to stay connected while doing this.";
  if (!window.confirm(warning)) return;
  try {
    await device.clearBluetoothBonds();
    setMessage("Bluetooth pairings cleared. The pad is ready to pair fresh with any host.");
  } catch (error) {
    setMessage(error instanceof Error ? error.message : "Could not clear Bluetooth pairings.", true);
  }
});

const isLinux = navigator.userAgent.includes("Linux");

if (!("serial" in navigator)) {
  connectUsbButton.disabled = true;
  connectUsbButton.title = "Web Serial is unavailable in this browser.";
}

if (!("bluetooth" in navigator)) {
  const unsupported = required<HTMLDivElement>("#unsupported");
  if (!window.isSecureContext) {
    unsupported.textContent = "Web Bluetooth requires HTTPS or localhost.";
  } else if (isLinux) {
    unsupported.textContent =
      "Web Bluetooth is disabled in this Linux browser. In Chrome, enable Experimental Web Platform features at chrome://flags/#enable-experimental-web-platform-features, relaunch Chrome, and reload this page.";
  }
  unsupported.classList.remove("hidden");
  connectButton.disabled = true;
}

renderBtProfiles();
render();
