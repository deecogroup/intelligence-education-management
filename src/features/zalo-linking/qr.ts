// QR code as one SVG path, drawn on the server (ADR 0029 §9): nothing is added to the browser bundle and no
// outside service sees the code.
import { encode } from "uqr";

export type QrPath = { size: number; path: string };

/** `size` modules square including the 4-module quiet zone; `path` draws the dark modules, one unit each. */
export function qrPath(text: string): QrPath {
  const { size, data } = encode(text, { ecc: "M", border: 4 });
  let path = "";
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!data[y][x]) continue;
      let width = 1;
      while (x + width < size && data[y][x + width]) width++;
      path += `M${x} ${y}h${width}v1h-${width}z`;
      x += width - 1;
    }
  }
  return { size, path };
}
