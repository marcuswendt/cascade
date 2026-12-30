/** Appends its own entries to a graph, printing each one only once it is reported saved. Usage: <file> <name> <count> */
import fs from 'node:fs';
import { GraphConflictError, revisionOf, saveGraphFile } from '../../server/src/graphSave.js';

const [file, name, count] = process.argv.slice(2) as [string, string, string];
for (let n = 0; n < Number(count);) {
  const text = fs.readFileSync(file, 'utf8');
  const document = JSON.parse(text);
  document.entries.push(`${name}:${n}`);
  try {
    await saveGraphFile(file, JSON.stringify(document), { base: revisionOf(text) });
    fs.writeSync(1, `${name}:${n}\n`);
    n++;
  } catch (error) {
    if (!(error instanceof GraphConflictError)) throw error;
  }
}
