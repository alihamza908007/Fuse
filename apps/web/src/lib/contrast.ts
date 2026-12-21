export function parseTokenBlock(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!block) throw new Error(`Token block not found: ${selector}`);
  const tokens: Record<string, string> = {};
  for (const declaration of block[1]!.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator === -1) continue;
    const name = declaration.slice(0, separator).trim();
    if (!name.startsWith("--")) continue;
    tokens[name] = declaration.slice(separator + 1).trim();
  }
  return tokens;
}

function parseHex(hex: string): [number, number, number] {
  const value = hex.trim();
  const short = value.match(/^#([0-9a-fA-F]{3})$/);
  if (short) {
    const [r, g, b] = short[1]!.split("");
    return [parseInt(`${r}${r}`, 16), parseInt(`${g}${g}`, 16), parseInt(`${b}${b}`, 16)];
  }
  const full = value.match(/^#([0-9a-fA-F]{6})$/);
  if (!full) throw new Error(`Expected a 3- or 6-digit hex colour, received: ${hex}`);
  return [
    parseInt(full[1]!.slice(0, 2), 16),
    parseInt(full[1]!.slice(2, 4), 16),
    parseInt(full[1]!.slice(4, 6), 16)
  ];
}

function luminance(hex: string): number {
  const channels = parseHex(hex).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

export function contrastRatio(hexA: string, hexB: string): number {
  const a = luminance(hexA);
  const b = luminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
