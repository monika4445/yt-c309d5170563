export function patchShader(source, patches, label) {
  let out = source;
  for (const [from, to] of patches) {
    const next = out.replace(from, to);
    if (next === out) {
      throw new Error(`${label} shader patch failed: ${String(from).slice(0, 48)}`);
    }
    out = next;
  }
  return out;
}
