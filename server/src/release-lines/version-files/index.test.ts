// Version files of every preset (release-lines-plan.md, B.13): only the version's own characters change, byte for byte,
// and a version the file does not itself hold is refused with where to look.
import { describe, expect, it } from 'vitest';
import type { FileSource } from '@kestrel/release-lines';
import { VERSION_PRESETS } from '@kestrel/release-lines';
import { readFileVersion, textOfBytes, writeFileVersion } from './index.ts';

const preset = (id: string, over: Partial<FileSource> = {}): FileSource => {
  const p = VERSION_PRESETS.find((x) => x.id === id)!;
  return { from: 'file', path: p.path || `conf/app.${id}`, field: p.field, ...(p.format === 'json' ? {} : { format: p.format }), ...over };
};

/** Files as people keep them: comments, odd spacing, the same version elsewhere, characters of every width. */
const FILES: Record<string, string> = {
  npm: '{\n\t"name" : "shop 😀",\n  "engines": { "version": "1.4.0" },\n  "version" :   "1.4.0" ,\n  "private":true}\n',
  cargo: '# 1.4.0 é😀\n[package]\nname = "shop"\nversion   =  "1.4.0"   # the version 1.4.0\nedition="2021"\n\n[dependencies]\nserde = { version = "1.4.0" }\n',
  'cargo-workspace': '[workspace]\nmembers = [ "a",\n  "b" ]\n[workspace.package]\nversion = \'1.4.0\'\n[workspace.dependencies]\na = "1.4.0"',
  python: '[build-system]\nrequires = ["hatchling"]\n[project]\nname="shop"\nversion="1.4.0"\ndynamic = ["readme"]\n',
  poetry: '[tool]\npoetry.name = "x"\n[tool.other]\nversion="1.4.0"\n[tool.poetry.dependencies]\npython = "^3"\n',
  'gradle-properties': '# version=1.4.0\r\norg.gradle.jvmargs=-Xmx2g \\\r\n  version=9\r\nversion : 1.4.0  \r\nversionCode=14\r\n',
  gradle: '// version = "1.4.0"\nplugins {\n  id("java")\n  kotlin("jvm") version "1.4.0"\n}\n\ngroup = "shop {"\nversion = "1.4.0" // {\nval other = "1.4.0"\ntasks.jar { manifest { version = "1.4.0" } }\n',
  maven: '<?xml version="1.0" encoding="UTF-8"?>\n<!-- 1.4.0 é😀 -->\n<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <parent><version>1.4.0</version></parent>\n  <version>\n    1.4.0\n  </version>\n  <dependencies><dependency><version>1.4.0</version></dependency></dependencies>\n</project>\n',
  dotnet: '<Project>\r\n  <PropertyGroup>\r\n    <LangVersion>12</LangVersion>\r\n  </PropertyGroup>\r\n  <PropertyGroup Condition="\'$(X)\'==\'\'">\r\n    <Version >1.4.0</Version>\r\n  </PropertyGroup>\r\n</Project>',
  pubspec: 'name: shop\ndescription: >-\n  version: 1.4.0\nversion:   1.4.0   # said twice\ndependencies:\n  http: ^1.4.0\n',
  helm: 'apiVersion: v2\nappVersion: "1.4.0"\nversion: \'1.4.0\'\n',
  xcode: '// !$*UTF8*$!\n{ objects = { A /* Debug MARKETING_VERSION = 9; */ = { buildSettings = { MARKETING_VERSION = 1.4.0; X_MARKETING_VERSION = 9; shellScript = "echo MARKETING_VERSION = 9;\\n"; }; };\n B = { buildSettings = { "MARKETING_VERSION" = "1.4.0"; }; }; }; }\n',
  text: '\n1.4.0\n\n',
  json: '{"version":"1.4.0"}',
  toml: 'version = """1.4.0"""\n',
  yaml: '---\nversion: "1.4.0"\n',
  pattern: 'name = "x"\r\n  version = "1.4.0"\r\nmin_version = "1.0"\r\n',
};
FILES.poetry = '[tool.poetry]\nname = "x"\nversion="1.4.0"\n[tool.other]\nversion="1.4.0"\n';
FILES.pattern = 'name = "x"\r\nversion = "1.4.0"\r\nmin-version: "1.0"\r\n';

/** The text with exactly the places that change marked, found by hand: every occurrence listed is the version. */
const nth = (text: string, needle: string, which: readonly number[], to: string): string => {
  let seen = -1;
  return text.replace(new RegExp(needle.replaceAll('.', '\\.'), 'g'), (m) => (which.includes((seen += 1)) ? to : m));
};
const PLACE: Record<string, readonly number[]> = { npm: [1], cargo: [1], 'cargo-workspace': [0], python: [0], poetry: [0], 'gradle-properties': [1], gradle: [2], maven: [2], dotnet: [0], pubspec: [1], helm: [1], xcode: [0, 1], text: [0], json: [0], toml: [0], yaml: [0], pattern: [0] };

describe('every preset', () => {
  it('has a file here', () => expect(Object.keys(FILES).sort()).toEqual(VERSION_PRESETS.map((p) => p.id).sort()));

  for (const id of Object.keys(FILES)) {
    it(`${id}: changes the version and no other byte`, () => {
      const source = preset(id);
      for (const mark of ['', '\uFEFF']) {
        const text = mark + FILES[id]!;
        expect(readFileVersion(text, source)).toEqual({ ok: true, value: '1.4.0' });
        const written = writeFileVersion(text, source, '1.5.0');
        const expected = nth(text, '1.4.0', PLACE[id]!, '1.5.0');
        expect(written).toEqual({ ok: true, value: id === 'toml' ? expected.replace('"""1.5.0"""', '"1.5.0"') : expected });
        // Writing the old version back gives the file it started from.
        if (id !== 'toml') expect(writeFileVersion((written as { value: string }).value, source, '1.4.0')).toEqual({ ok: true, value: text });
      }
    });

    it(`${id}: writes any version it can hold so that it reads back the same, or refuses`, () => {
      const source = preset(id);
      for (const version of ['2.0', '57', '007', '1.10', 'true', 'aurora', '2026.04.09', 'a "b" \'c\'', 'x\\y', '<a>&$b ${c} $(d)', 'é😀', '#1: x', 'a//b', '1;2}']) {
        const written = writeFileVersion(FILES[id]!, source, version);
        if (written.ok) expect(readFileVersion(written.value, source), version).toEqual({ ok: true, value: version });
        else expect(written.reason).toMatch(/cannot hold the version/);
      }
      expect(writeFileVersion(FILES[id]!, source, '2.0').ok).toBe(true);
    });
  }
});

const reason = (text: string, source: FileSource): string => {
  const read = readFileVersion(text, source);
  expect(writeFileVersion(text, source, '9.9.9').ok).toBe(false);
  return read.ok ? `read ${read.value}` : read.reason;
};

describe('a version that is not in the file', () => {
  it('is refused for a Cargo member, pointing to the workspace', () => {
    for (const text of ['[package]\nversion.workspace = true\n', '[package]\nversion = { workspace = true }\n']) expect(reason(text, preset('cargo'))).toMatch(/workspace's version.*root Cargo\.toml/);
  });

  it('is refused for a pyproject whose build tool sets it', () => {
    expect(reason('[project]\nname = "x"\ndynamic = ["version"]\n', preset('python'))).toMatch(/"dynamic"/);
  });

  it('is refused for Maven properties and a version taken from the parent', () => {
    expect(reason('<project><version>${revision}</version></project>', preset('maven'))).toMatch(/project\.properties\.revision/);
    expect(reason('<project><parent><version>1.0</version></parent></project>', preset('maven'))).toMatch(/parent's pom\.xml/);
    expect(readFileVersion('<project><properties><revision>1.0</revision></properties></project>', preset('maven', { field: 'project.properties.revision' }))).toEqual({ ok: true, value: '1.0' });
  });

  it('is refused for an MSBuild property', () => {
    expect(reason('<Project><PropertyGroup><Version>$(VersionPrefix)-ci</Version></PropertyGroup></Project>', preset('dotnet'))).toMatch(/Project\.PropertyGroup\.VersionPrefix/);
  });

  it('is refused for Gradle expressions', () => {
    for (const text of ['version = libs.versions.app.get()\n', 'version = "1.4.$patch"\n', 'version = "1.4." + patch\n', 'version = findProperty("v") ?: "1"\n', 'version = "1.4.0".trim()\n', 'version rootProject.version\n']) expect(reason(text, preset('gradle')), text).toMatch(/gradle\.properties/);
    expect(reason('def version = "1"\n', preset('gradle'))).toMatch(/no "version"/);
  });

  it('is refused for Xcode settings that differ or refer to another', () => {
    expect(reason('MARKETING_VERSION = 1.0;\nMARKETING_VERSION = 2.0;', preset('xcode'))).toMatch(/different versions \(1\.0, 2\.0\)/);
    expect(reason('MARKETING_VERSION = "$(APP_VERSION)";', preset('xcode'))).toMatch(/worked out/);
  });
});

describe('places', () => {
  it('reads Gradle blocks in Groovy and Kotlin', () => {
    const android = preset('gradle', { path: 'app/build.gradle', field: 'android.defaultConfig.versionName' });
    for (const text of ["android {\n  defaultConfig {\n    versionName '1.4.0'\n  }\n}\n", 'android { defaultConfig { versionName = "1.4.0" } }', 'android { defaultConfig { versionName("1.4.0") } }']) {
      expect(readFileVersion(text, android), text).toEqual({ ok: true, value: '1.4.0' });
      expect(writeFileVersion(text, android, '1.5')).toEqual({ ok: true, value: text.replace('1.4.0', '1.5') });
    }
  });

  it('reads an xcconfig, and leaves its comment', () => {
    const source = preset('xcode', { path: 'Config/App.xcconfig' });
    expect(writeFileVersion('// MARKETING_VERSION = 9\nMARKETING_VERSION = 1.4.0 // now\n', source, '1.5')).toEqual({ ok: true, value: '// MARKETING_VERSION = 9\nMARKETING_VERSION = 1.5 // now\n' });
    expect(writeFileVersion('MARKETING_VERSION = 1.4.0\n', source, 'a//b').ok).toBe(false);
  });

  it('reads an unquoted YAML number as its own text, and quotes what would stop being text', () => {
    const source = preset('yaml');
    expect(readFileVersion('version: 1.10\n', source)).toEqual({ ok: true, value: '1.10' });
    expect(writeFileVersion('version: 1.10\n', source, '1.20')).toEqual({ ok: true, value: 'version: 1.20\n' });
    expect(writeFileVersion('version: 1.4.0\n', source, '1.5')).toEqual({ ok: true, value: 'version: "1.5"\n' });
  });

  it('refuses a file it cannot parse, a missing or repeated place, and a value that is no version', () => {
    expect(reason('[package', preset('cargo'))).toMatch(/not valid TOML/);
    expect(reason('a: [', preset('yaml'))).toMatch(/not valid YAML/);
    expect(reason('<a>', preset('maven'))).toMatch(/not valid XML/);
    expect(reason('version: a\nversion: b\n', preset('yaml'))).toMatch(/not valid YAML/);
    expect(reason('[package]\nname="x"\n', preset('cargo'))).toMatch(/no "package\.version"/);
    expect(reason('[package]\nversion=1\n', preset('cargo'))).toMatch(/not text/);
    expect(reason('version=1\nversion=2\n', preset('gradle-properties'))).toMatch(/more than once/);
    expect(reason('<Project><PropertyGroup><Version>1</Version></PropertyGroup><PropertyGroup><Version>2</Version></PropertyGroup></Project>', preset('dotnet'))).toMatch(/more than once/);
    expect(reason('1.0\n2.0\n', preset('text'))).toMatch(/more than the version/);
    expect(reason(' \n', preset('text'))).toMatch(/empty/);
    expect(reason('version = "1"\nversion = "2"\n', preset('pattern'))).toMatch(/2 places/);
    expect(reason('nothing', preset('pattern'))).toMatch(/Nothing in/);
    expect(readFileVersion('{"version":""}', preset('npm'))).toMatchObject({ ok: false, reason: expect.stringMatching(/not a version/) });
  });

  it('takes only bytes it can write back unchanged', () => {
    expect(textOfBytes(Buffer.from('é'))).toBe('é');
    expect(textOfBytes(Buffer.from([0x76, 0xff, 0x31]))).toBeNull();
    expect(textOfBytes(Buffer.from('v', 'utf16le').subarray(0, 1))).toBe('v');
  });
});
