import { t } from '../../../i18n.mjs';

// Saving a formula and reading a calculated cell both report a category and a diagnostic.
// Keep the category fallback for hosts that send different wording.
export function formulaErrorMessage(code: string, message: string) {
  const position = /^(?:Unexpected token|Invalid string) at (\d+)$/.exec(message);
  if (position) return t('workspacePages.formulaErrors.character', { position: Number(position[1]) + 1 });
  const args = /^Wrong argument types for (.+)$/.exec(message);
  if (args) return t('workspacePages.formulaErrors.arguments', { name: args[1] });
  const property = /^Unknown or ambiguous property: (.*)$/s.exec(message);
  if (property) return t('workspacePages.formulaErrors.property', { name: property[1] });
  const fn = /^Unknown function: (.+)$/.exec(message);
  if (fn) return t('workspacePages.formulaErrors.function', { name: fn[1] });
  switch (message) {
    case 'Expected (':
    case 'Expected )': return t('workspacePages.formulaErrors.parentheses');
    case 'prop() expects a column name or ID': return t('workspacePages.formulaErrors.prop');
    case 'if() expects a condition and matching branches': return t('workspacePages.formulaErrors.if');
    case 'Expected two numbers or two strings': return t('workspacePages.formulaErrors.add');
    case 'Incompatible comparison': return t('workspacePages.formulaErrors.compare');
    case 'Invalid date':
    case 'Invalid date or time zone':
    case 'Date is out of range': return t('workspacePages.formulaErrors.date');
    case 'Calculation did not yield a finite number':
    case 'Rollup did not yield a finite number': return t('workspacePages.formulaErrors.number');
  }
  switch (code) {
    case 'FORMULA_SYNTAX': return t('workspacePages.formulaErrors.syntax');
    case 'FORMULA_TYPE': return t('workspacePages.formulaErrors.type');
    case 'FORMULA_CYCLE': return t('workspacePages.formulaErrors.cycle');
    case 'FORMULA_LIMIT': return t('workspacePages.formulaErrors.limit');
    default: return t('workspacePages.formulaErrors.value');
  }
}
