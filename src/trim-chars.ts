// Trims a run of unwanted characters from one end in a single pass: an anchored
// `[...]+$` retries from every position of a long run that does not reach the end.
// `junk` matches one character, and carries no `g` or `y` flag.

export function trimStartWhile(text: string, junk: RegExp): string {
  let start = 0;
  while (start < text.length && junk.test(text.charAt(start))) start++;
  return text.slice(start);
}

export function trimEndWhile(text: string, junk: RegExp): string {
  let end = text.length;
  while (end > 0 && junk.test(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}
