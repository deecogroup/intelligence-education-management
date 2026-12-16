// The shared DateInput shows and accepts `dd/MM/yyyy` (issue #206); specs keep ISO dates in their
// fixtures and convert at the field with this helper. Non-ISO text is returned unchanged.
export function isoToDmy(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}
