export type SideToolsTranslation = (key: string, values?: Record<string, unknown>) => string;

export const untranslated: SideToolsTranslation = key => key;
