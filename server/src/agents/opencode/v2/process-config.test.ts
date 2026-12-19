import { describe, expect, it } from 'vitest';
import { majorOf, serveArgs } from '@kestrel/provider-opencode/adapter/process';
import { serverNames } from '@kestrel/provider-opencode/adapter/user-config';

describe('which OpenCode a program is', () => {
  it('reads the generation from --version, whatever surrounds the number', () => {
    expect(majorOf('opencode v2.5.1\n')).toBe(2);
    expect(majorOf('2.5.1')).toBe(2);
    expect(majorOf('opencode 1.14.25')).toBe(1);
    expect(majorOf('v3.0.0-beta.1')).toBe(2);
    expect(majorOf('0.0.0-dev-202611170722')).toBe(1);
    expect(majorOf('not a version')).toBeNull();
  });

  it('leaves --pure out for OpenCode 2, which does not have it', () => {
    expect(serveArgs(true, 1)).toContain('--pure');
    expect(serveArgs(true, 2)).toEqual(['serve', '--hostname=127.0.0.1', '--port=0']);
  });
});

describe('user configuration', () => {
  it("reads server names from a user's file in either format", () => {
    expect(serverNames('{"mcp":{"a":{"type":"local"},"b":{"type":"remote"}}}')).toEqual(['a', 'b']);
    expect(serverNames('{"mcp":{"timeout":{"startup":5},"servers":{"a":{"type":"local"}}}}')).toEqual(['a']);
  });
});
