import { KEY_CATALOG, type CatalogAction } from "./keys";

interface PickerKey {
  label: string;
  page: number;
  usage: number;
  wide?: number; // flex-grow multiplier for keys like Space, Enter, Backspace
}

function fromCatalog(matchLabel: string, displayLabel?: string, wide?: number): PickerKey {
  const action = KEY_CATALOG.find((a: CatalogAction) => a.label === matchLabel);
  if (!action) throw new Error(`Key not found in catalog: ${matchLabel}`);
  return { label: displayLabel ?? action.label, page: action.page, usage: action.usage, wide };
}

const letterKeys = (letters: string): PickerKey[] => letters.split("").map((l) => fromCatalog(l));

// Rows approximate a real keyboard's staggered layout. Every key here must
// exist in KEY_CATALOG (keys.ts) - the same source of truth the rest of the
// app and the firmware protocol use for page/usage values.
const MAIN_ROWS: PickerKey[][] = [
  [fromCatalog("Escape", "Esc", 1), ...Array.from({ length: 12 }, (_, i) => fromCatalog(`F${i + 1}`))],
  [
    fromCatalog("` / ~", "`"),
    ...letterKeys("1234567890"),
    fromCatalog("- / _", "-"), fromCatalog("= / +", "="), fromCatalog("Backspace", undefined, 2),
  ],
  [
    fromCatalog("Tab", undefined, 1.5), ...letterKeys("QWERTYUIOP"),
    fromCatalog("[ / {", "["), fromCatalog("] / }", "]"), fromCatalog("\\ / |", "\\", 1.5),
  ],
  [
    ...letterKeys("ASDFGHJKL"),
    fromCatalog("; / :", ";"), fromCatalog("' / quote", "'"), fromCatalog("Enter", undefined, 2),
  ],
  [
    ...letterKeys("ZXCVBNM"),
    fromCatalog(", / <", ","), fromCatalog(". / >", "."), fromCatalog("/ / ?", "/"),
  ],
  [fromCatalog("Space", undefined, 6)],
];

const NAV_CLUSTER: PickerKey[][] = [
  [fromCatalog("Print Screen", "PrtSc"), fromCatalog("Insert", "Ins"), fromCatalog("Home")],
  [fromCatalog("Delete", "Del"), fromCatalog("End"), fromCatalog("Page Up", "PgUp")],
  [fromCatalog("Page Down", "PgDn")],
  [fromCatalog("Up Arrow", "↑")],
  [fromCatalog("Left Arrow", "←"), fromCatalog("Down Arrow", "↓"), fromCatalog("Right Arrow", "→")],
];

function keyButton(
  pick: PickerKey,
  isSelected: (page: number, usage: number) => boolean,
  onSelect: (page: number, usage: number) => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "kb-key";
  if (pick.wide) button.style.flexGrow = String(pick.wide);
  if (isSelected(pick.page, pick.usage)) button.classList.add("selected");
  button.textContent = pick.label;
  button.addEventListener("click", () => onSelect(pick.page, pick.usage));
  return button;
}

/**
 * Renders a full virtual keyboard into `container`. Clicking any key calls
 * `onSelect` with that key's HID page/usage - the same shape used
 * throughout the rest of the app (Action.page / Action.usage).
 */
export function renderKeyboardPicker(
  container: HTMLElement,
  selected: { page: number; usage: number },
  onSelect: (action: { page: number; usage: number }) => void,
): void {
  container.replaceChildren();
  const isSelected = (page: number, usage: number) => page === selected.page && usage === selected.usage;
  const pick = (page: number, usage: number) => onSelect({ page, usage });

  const main = document.createElement("div");
  main.className = "kb-main";
  for (const row of MAIN_ROWS) {
    const rowEl = document.createElement("div");
    rowEl.className = "kb-row";
    for (const key of row) rowEl.append(keyButton(key, isSelected, pick));
    main.append(rowEl);
  }

  const nav = document.createElement("div");
  nav.className = "kb-nav";
  for (const row of NAV_CLUSTER) {
    const rowEl = document.createElement("div");
    rowEl.className = "kb-row";
    for (const key of row) rowEl.append(keyButton(key, isSelected, pick));
    nav.append(rowEl);
  }

  const layout = document.createElement("div");
  layout.className = "kb-layout";
  layout.append(main, nav);
  container.append(layout);
}
