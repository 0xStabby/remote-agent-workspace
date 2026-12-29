import { test, expect } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { csvRows, zipEntries, zipFile, fileType } from '../src/lib/document-files';
test('CSV tables preserve commas, escaped quotes, blank cells and multiline fields', () => {
  expect(
    csvRows('Name,Note,Cost\r\n"GPU, large","Two ""slots""\nrequired",42\r\nEmpty,,\r\n'),
  ).toEqual([
    ['Name', 'Note', 'Cost'],
    ['GPU, large', 'Two "slots"\nrequired', '42'],
    ['Empty', '', ''],
  ]);
});
test('ZIP members can be listed and read without extracting filesystem paths', () => {
  const bytes = zipSync({
    'nested/report.csv': strToU8('A,B\n1,2'),
    '../notes.txt': strToU8('notes'),
  });
  expect(zipEntries(bytes).map((e) => e.name)).toEqual(['nested/report.csv', '../notes.txt']);
  expect(new TextDecoder().decode(zipFile(bytes, '../notes.txt'))).toBe('notes');
  expect(() => zipFile(bytes, 'missing')).toThrow('not found');
  expect(fileType('budget.XLSX')).toContain('spreadsheetml');
});
test('ZIP inspection rejects excessive expansion before decompressing members', () => {
  const bytes = zipSync({ 'huge.txt': new Uint8Array(65 * 1024 * 1024) });
  expect(() => zipEntries(bytes)).toThrow('too large');
});
