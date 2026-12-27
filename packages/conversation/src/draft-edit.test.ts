import { describe, expect, it } from 'vitest';
import { applyChange, deleteChange, pasteChange } from './draft-edit.ts';

/** `|` marks the caret (two of them, a selection). */
const read = (marked: string) => {
  const start = marked.indexOf('|');
  const text = marked.replaceAll('|', '');
  const second = marked.indexOf('|', start + 1);
  return { text, start, end: second < 0 ? start : second - 1 };
};
const show = ({ text, start }: { text: string; start: number }) => `${text.slice(0, start)}|${text.slice(start)}`;

describe('pasting into a quote', () => {
  const paste = (marked: string, pasted: string) => {
    const { text, start, end } = read(marked);
    return show(applyChange(text, pasteChange(text, start, end, pasted)));
  };

  it('quotes every pasted line, blank lines too', () => {
    expect(paste('> |', 'one\ntwo\n\nthree')).toBe('> one\n> two\n> \n> three|');
    expect(paste('>|', 'one\ntwo')).toBe('>one\n> two|');
    expect(paste('before\n> a | b\nafter', 'one\ntwo')).toBe('before\n> a one\n> two| b\nafter');
  });
  it('keeps every level of a nested quote', () => {
    expect(paste('> > |', 'one\ntwo')).toBe('> > one\n> > two|');
    expect(paste('>> |', 'one\ntwo')).toBe('>> one\n>> two|');
    expect(paste('> > |', '> > one\n> > two')).toBe('> > one\n> > two|');
    expect(paste('> |', 'one\n> > two')).toBe('> one\n> > two|');
  });
  it('takes a very long paste', () => {
    const lines = 150_000;
    const [edit] = pasteChange('> ', 2, 2, 'a\n'.repeat(lines)).edits;
    expect(edit!.inserted).toBe('a\n> '.repeat(lines));
  });
  it('replaces a selection', () => {
    expect(paste('> a |old| b', 'one\ntwo')).toBe('> a one\n> two| b');
  });
  it('does not quote text twice that was copied from a quote', () => {
    expect(paste('> |', 'one\n> two')).toBe('> one\n> two|');
    expect(paste('> |', '> one\n> two')).toBe('> one\n> two|');
  });
  it('leaves a paste as it is outside a quote, before its marker and in a code block', () => {
    expect(paste('|', 'one\ntwo')).toBe('one\ntwo|');
    expect(paste('|> a', 'one\ntwo\n')).toBe('one\ntwo\n|> a');
    expect(paste('```\n> |\n```', 'one\ntwo')).toBe('```\n> one\ntwo|\n```');
  });
});

describe('Backspace at the start of a quote line', () => {
  const erase = (marked: string, forward = false) => {
    const { text, start } = read(marked);
    const change = deleteChange(text, start, start, forward);
    return change && show(applyChange(text, change));
  };

  it('takes the whole marker at once, with or without text after it', () => {
    expect(erase('> one\n> |')).toBe('> one\n|');
    expect(erase('> one\n> |two\n> three')).toBe('> one\n|two\n> three');
    expect(erase('> |')).toBe('|');
    expect(erase('>|')).toBe('|');
    expect(erase('  > |a')).toBe('|a');
  });
  it('takes one level of a nested quote', () => {
    expect(erase('> > |')).toBe('> |');
    expect(erase('>> |a')).toBe('>|a');
  });
  it('is an ordinary delete elsewhere', () => {
    for (const marked of ['> a|', '>| a', '|> a', 'a > |', '```\n> |\n```']) expect(erase(marked)).toBeNull();
    expect(erase('> |a', true)).toBeNull();
  });
});
