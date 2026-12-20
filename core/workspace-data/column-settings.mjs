/** Restore just this column's entries at their old positions, keeping edits to other columns. */
export function restoreColumnSettings(current, before, id) {
  const settings = { ...current };
  for (const key of ['columns', 'filters', 'sorts']) {
    if (!before[key] || !current[key]) continue;
    const entries = [...current[key]];
    before[key].forEach((entry, index) => {
      if ((key === 'columns' ? entry : entry.propertyId) === id) entries.splice(index, 0, entry);
    });
    settings[key] = entries;
  }
  if (before.columnWidths?.[id] != null) settings.columnWidths = { ...current.columnWidths, [id]: before.columnWidths[id] };
  for (const key of ['groupBy', 'subItems']) {
    if (before[key] === id && current[key] == null) settings[key] = id;
  }
  return settings;
}
