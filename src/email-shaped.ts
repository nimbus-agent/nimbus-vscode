// Pure: the one e-mail-shape test. An e-mail address is never shown.

const EMAIL_SHAPE = /[^\s@]+@[^\s@]+\.[^\s@]+/;

export function isEmailShaped(s: string): boolean {
  return EMAIL_SHAPE.test(s);
}

export function nameOr(name: string | null, fallback: string): string {
  if (name === null || name.trim() === "" || isEmailShaped(name)) return fallback;
  return name;
}
