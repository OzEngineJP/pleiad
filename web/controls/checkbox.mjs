/**
 * @param {{ document?: Document, id?: string, name?: string, value?: string,
 *   checked?: boolean, indeterminate?: boolean, disabled?: boolean }} [options]
 */
export function createCheckbox({
  document = globalThis.document, id, name, value,
  checked = false, indeterminate = false, disabled = false,
} = {}) {
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'ui-checkbox';
  if (id !== undefined) input.id = id;
  if (name !== undefined) input.name = name;
  if (value !== undefined) input.value = value;
  input.defaultChecked = checked;
  input.indeterminate = indeterminate;
  input.disabled = disabled;
  return input;
}
