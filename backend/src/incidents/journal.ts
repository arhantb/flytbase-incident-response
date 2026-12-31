import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class IncidentJournal<T> {
  constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  load(): T[] {
    if (!existsSync(this.path)) return [];
    const data = readFileSync(this.path);
    const end = data.lastIndexOf(10) + 1;
    const records = data.subarray(0, end).toString('utf8').split('\n').filter(Boolean).map((line, i) => {
      try { return JSON.parse(line) as T; }
      catch { throw new Error(`Incident journal has an invalid record at line ${i + 1}`); }
    });
    if (end < data.length) {
      truncateSync(this.path, end);
      console.warn('[incidents] discarded an incomplete final journal record');
    }
    return records;
  }

  append(record: T): void {
    const descriptor = openSync(this.path, 'a', 0o600);
    try {
      writeFileSync(descriptor, JSON.stringify(record) + '\n', 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  }
}
