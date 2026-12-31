import enStrings from './strings/en.json';

export type StringKey = keyof typeof enStrings;

let activeStrings: Partial<Record<StringKey, string>> = {};

export function t(key: StringKey, vars?: Record<string, string | number>): string {
  const template = activeStrings[key] ?? enStrings[key];
  if (!vars) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) =>
    Object.prototype.hasOwnProperty.call(vars, token) ? String(vars[token]) : match
  );
}

export function tList(key: StringKey): string[] {
  return t(key)
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function setLocaleStrings(overrides: Partial<Record<StringKey, string>>): void {
  activeStrings = { ...overrides };
}

export function resetLocaleStrings(): void {
  activeStrings = {};
}
