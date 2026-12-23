import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readVersionField, writeVersionField } from './version-file.ts';

const pkg = `{
  "name": "demo",
  "version": "0.4.9",
  "scripts": { "version": "echo not this one" },
  "nested": {"tool": {"version" :  "1.2.3-beta.1"}},
  "list": [ {"version": "9.9.9"} ]
}
`;

describe('readVersionField', () => {
  it('reads a top-level and a dotted field', () => {
    assert.deepEqual(readVersionField(pkg, 'version'), { ok: true, value: '0.4.9' });
    assert.deepEqual(readVersionField(pkg, 'nested.tool.version'), { ok: true, value: '1.2.3-beta.1' });
    assert.deepEqual(readVersionField(pkg, 'scripts.version'), { ok: true, value: 'echo not this one' });
  });

  it('reads escapes as JSON does', () => {
    assert.deepEqual(readVersionField('{"v":"1.0.0-\\u0061"}', 'v'), { ok: true, value: '1.0.0-a' });
  });

  it('refuses, saying why, when the field is missing, not text, repeated, or the file is not JSON', () => {
    const refused = (text: string, field: string, pattern: RegExp) => {
      const r = readVersionField(text, field);
      assert.ok(!r.ok, `${field} in ${text}`);
      assert.match(r.reason, pattern);
    };
    refused(pkg, 'missing', /no "missing"/);
    refused(pkg, 'nested.tool.missing', /no "nested\.tool\.missing"/);
    refused(pkg, 'name.version', /no "name\.version"/);
    refused('{"version": 4}', 'version', /not text/);
    refused('{"version": "1", "version": "2"}', 'version', /more than once/);
    // A repeated parent shadows the whole object that holds the field: JSON readers see the last one.
    refused('{"package":{"version":"1.0.0"},"package":{}}', 'package.version', /"package" appears more than once/);
    refused('{"package":{},"package":{"version":"1.0.0"}}', 'package.version', /"package" appears more than once/);
    refused('{"version": "1",}', 'version', /not valid JSON/);
    refused('[]', 'version', /no "version"/);
    refused('', 'version', /not valid JSON/);
  });
});

describe('writeVersionField', () => {
  it('changes only the value of the field, keeping every other character', () => {
    const r = writeVersionField(pkg, 'version', '0.4.10');
    assert.ok(r.ok);
    assert.equal(r.value, pkg.replace('"version": "0.4.9"', '"version": "0.4.10"'));
  });

  it('changes a nested field and keeps odd spacing', () => {
    const r = writeVersionField(pkg, 'nested.tool.version', '1.2.3');
    assert.ok(r.ok);
    assert.equal(r.value, pkg.replace('"version" :  "1.2.3-beta.1"', '"version" :  "1.2.3"'));
  });

  it('keeps CRLF line ends, tabs and a missing final newline', () => {
    const text = '{\r\n\t"version": "1.0.0",\r\n\t"x": "é"\r\n}';
    const r = writeVersionField(text, 'version', '1.0.1');
    assert.ok(r.ok);
    assert.equal(r.value, '{\r\n\t"version": "1.0.1",\r\n\t"x": "é"\r\n}');
  });

  it('reads and writes past a byte order mark, keeping it', () => {
    const r = writeVersionField('\uFEFF{"version":"1.0.0"}', 'version', '1.0.1');
    assert.deepEqual(r, { ok: true, value: '\uFEFF{"version":"1.0.1"}' });
  });

  it('reads back what it wrote', () => {
    const r = writeVersionField(pkg, 'nested.tool.version', '2.0.0-rc.1');
    assert.ok(r.ok);
    assert.deepEqual(readVersionField(r.value, 'nested.tool.version'), { ok: true, value: '2.0.0-rc.1' });
  });

  it('refuses to write past a repeated parent, whose later copy readers would see', () => {
    const r = writeVersionField('{"package":{"version":"1.0.0"},"package":{}}', 'package.version', '1.0.1');
    assert.ok(!r.ok);
    assert.match(r.reason, /more than once/);
  });

  it('refuses a file nested too deeply, even outside the field, instead of throwing', () => {
    const deep = `{"version":"1.0.0","x":${'['.repeat(10_000)}${']'.repeat(10_000)}}`;
    assert.doesNotThrow(() => readVersionField(deep, 'version'));
    const read = readVersionField(deep, 'version');
    assert.ok(!read.ok);
    assert.match(read.reason, /nested/);
    const write = writeVersionField(deep, 'version', '1.0.1');
    assert.ok(!write.ok);
    assert.match(write.reason, /nested/);
    assert.deepEqual(readVersionField(`{"version":"1.0.0","x":${'['.repeat(100)}${']'.repeat(100)}}`, 'version'), { ok: true, value: '1.0.0' });
  });

  it('writes a version of any format, escaped, and refuses text that is none and what reading refuses', () => {
    const named = writeVersionField('{"version":"1"}', 'version', 'a"\\b');
    assert.deepEqual(named, { ok: true, value: '{"version":"a\\"\\\\b"}' });
    const bad = writeVersionField(pkg, 'version', 'a\nb');
    assert.ok(!bad.ok);
    assert.match(bad.reason, /one line/);
    const missing = writeVersionField(pkg, 'nope', '1.0.0');
    assert.ok(!missing.ok);
    assert.match(missing.reason, /no "nope"/);
  });
});
