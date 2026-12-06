import { FormControl } from '@angular/forms';
import { plainText, requiredText, singleLine } from './finding-fields';

const c = (value: string) => new FormControl(value);

// Same rules as backend/src/findings/finding.schema.ts (trim, then the pattern).
describe('finding field validators', () => {
  it.each(['', ' ', '\t\n  '])('requiredText: %j is empty', (v) => {
    expect(requiredText(c(v))).toEqual({ required: true });
  });

  it('requiredText: anything else is fine', () => {
    expect(requiredText(c(' x '))).toBeNull();
  });

  it.each(['Stale key', 'Ünïcödé — ok', '  padded  ', 'trailing newline\n'])(
    'singleLine accepts %j (after trimming)',
    (v) => expect(singleLine(c(v))).toBeNull(),
  );

  it.each(['a\nb', 'a\tb', 'bell\u0007', 'nul\u0000x', 'del\u007f', 'c1\u0085x'])(
    'singleLine refuses %j',
    (v) => expect(singleLine(c(v))).toEqual({ controlCharacters: true }),
  );

  it.each(['line 1\nline 2', 'a\tb', 'a\r\nb', 'Ünïcödé'])('plainText accepts %j', (v) =>
    expect(plainText(c(v))).toBeNull(),
  );

  it.each(['bell\u0007', 'nul\u0000x', 'esc\u001b[0m', 'del\u007f'])('plainText refuses %j', (v) =>
    expect(plainText(c(v))).toEqual({ controlCharacters: true }),
  );
});
