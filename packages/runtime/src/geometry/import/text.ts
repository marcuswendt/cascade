/** Each line that is not blank, trimmed, with its number from 1. No array of lines: a text model can be hundreds of megabytes. */
export function eachLine(text: string, visit: (line: string, number: number) => void): void {
  let number = 0;
  for (let start = 0; start < text.length; ) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = text.length;
    number += 1;
    const line = text.slice(start, end).trim();
    if (line) visit(line, number);
    start = end + 1;
  }
}
