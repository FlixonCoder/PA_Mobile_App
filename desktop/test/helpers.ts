/** Stands in for JsonFile, so nothing here needs Electron or the disk. */
export function memory<T extends object>(start: T) {
  let data = structuredClone(start);
  return { get all() { return data; }, set(patch: Partial<T>) { data = { ...data, ...structuredClone(patch) }; } };
}
