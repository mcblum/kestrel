import { describe, expect, it } from 'vitest';
import { appLinkTarget, artifactAppLink, artifactOpenUrl, OPEN_PAGE_MAX, openPageOf } from './artifact-open-link.ts';

const target = { artifactId: '11111111-1111-4111-8111-111111111111', versionId: '22222222-2222-4222-8222-222222222222' };
const PAGE = 'https://share.example.test/a/_/open';

describe('a link that opens an artifact in Kestrel', () => {
  it('holds the two ids after the #, which the page’s host is never sent, and nothing else', () => {
    const url = new URL(artifactOpenUrl(PAGE, target));
    expect(`${url.origin}${url.pathname}`).toBe(PAGE);
    expect(url.search).toBe('');
    expect(url.hash).toBe(`#artifact/${target.artifactId}/${target.versionId}`);
  });

  it('is made only of ids', () => {
    expect(() => artifactOpenUrl(PAGE, { ...target, versionId: 'x|<!channel>' })).toThrow(/no id a link can carry/);
  });

  it('the app’s address reads back to the same version, and nothing near it does', () => {
    const link = artifactAppLink(target);
    expect(appLinkTarget(link)).toEqual(target);
    expect(appLinkTarget(`${link}/`)).toEqual(target);
    for (const other of [null, '', PAGE, `${link}/rename`, `${link}?x=1`, `${link}#x`, ` ${link}`, `${link}\n`, link.replace('open', 'run'), link.replace('artifact/', 'session/'), link.replace(target.versionId, '..'), link.replace('kestrel:', 'https:')]) expect(appLinkTarget(other)).toBeNull();
  });

  it('takes only a plain https page from the service', () => {
    expect(openPageOf(PAGE)).toBe(PAGE);
    for (const bad of [undefined, null, 7, 'http://share.example.test/open', 'https://share.example.test', 'https://user@share.example.test/open', `${PAGE}?a=b`, `${PAGE}#x`, `${PAGE}|x`, 'javascript:alert(1)', `https://share.example.test/${'x'.repeat(OPEN_PAGE_MAX)}`]) expect(openPageOf(bad)).toBeNull();
  });
});
