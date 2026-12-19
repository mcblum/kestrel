// The vectors kestrel-connect.md gives for a phone that opens an artifact straight from Kestrel Connect ("Artifacts held
// on Kestrel Connect", "Vectors for a phone"): the ids, one sealed piece, and one sealed record, each from fixed inputs.
// Changing any of these changes what a phone must do: change the document with them.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { openRecord, sealWith, tagOf } from '../connect/account-key.ts';
import { ARTIFACT_LABELS, asHeldArtifact, type HeldArtifact } from '../shared/artifact-manifest.ts';
import { openChunk, sealChunk } from './seal.ts';

const ID_KEY = Buffer.alloc(32, 0x01);
const CONTENT_KEY = Buffer.alloc(32, 0x42);
const ADK = Buffer.alloc(32, 0x07);
const SALT = Buffer.alloc(16, 0x09);
const ARTIFACT = '00000000-0000-4000-8000-000000000001';
const VERSION = '00000000-0000-4000-8000-000000000002';
const PLAIN = Buffer.from('# Week 51\n', 'utf8');

const SEALED_RECORD = 'AgkJCQkJCQkJCQkJCQkJCQlU23zD6vkvySnmJPtYlG9RIsOmRp4muv7Jn0MoiOhtpqr1XOwllgw0cl3zQ5p26prKkBsWIqffP9NBs7cY6sLJkj6PQE_TH1ZgV7kuqXmB_rqmx2MUNjd4CLBd3TWMI_dFPR3htBPdfNgtlXMH2oXnT5MI3Yf8Z7jO-xxPmpY0Cz7fjrlelqU3DBaeRKbklp1YznKMl_4DHlQRp8qXkrYxHQfunUKOeElb3uArETzluyQw6Qf2aOz1h8y9wx8gDk0iSeROx2RJmfm69LHuoM-1XfPTjQMIVBmM2d5OeghRjBX8UhNxeYypHbU1kMQWxSGacZ4zE5lQYFMcsdgeH80B6_8KLyr4gj-yKcJV3y6PfmV5vhS484wHtLlnYRNo9EUNMs3wldHyvbr3MvvL78eHDsOBVK4EvjBRx-elpE--7qz2_pT0A_JWGseV6Srdplvjpsm_t3dquwQxc1hgOZCMxoPNcSHCQSFbt3UT03A_Px_IYNwxiEs6GX5FXWYoAJt1GiXFO25V9ot0ANLUnxLKhekUwIHhWWqdyyab6ScFM7UhTfRkqPBNqDqSw7PuEcS0XMVLDI1I8vYgkCkDeTSV3ynS2ucGd8mWP1fiZJ0XjXuEYT17UExXcKFa12WTp2hUKF0Ngw8V55HSAu9ANOR3-lvxk_GLLLngRyyCR7j7sShSH7BrGV6b0uuJCVQfPtJfXAIw9wmIUEZTmhgJW-0uD4Q4e0MHTX-VPJ-obMyzTeSov82kTvAeEFlKuryEpPgui4KR35iS_flo2sivlS3y';

describe('the vectors a phone opens an artifact by', () => {
  const body: HeldArtifact = {
    v: 1,
    record: {
      v: 1, id: ARTIFACT, scope: { kind: 'account' }, createdAt: 1766016000000,
      fields: { name: [1766016000000, 'reports/week-51.md'] },
      versions: [{ id: VERSION, at: 1766016000000, size: PLAIN.length, mediaType: 'text/markdown', sha256: createHash('sha256').update(PLAIN).digest('hex'), chunks: 1, by: { kind: 'user' } }],
      dropped: [],
    },
    manifests: { [VERSION]: { key: CONTENT_KEY.toString('base64'), objects: [{ id: 'n4ANHsRvUYGHnHRTyW58IQ', bytes: PLAIN.length + 16 }] } },
  };

  it('gives the ids', () => {
    expect(tagOf(ID_KEY, ARTIFACT_LABELS.list)).toBe('d2DVRwuNe-6W1iyos2gXjQ');
    expect(tagOf(ID_KEY, ARTIFACT_LABELS.record(ARTIFACT))).toBe('Tey_DfylCqU86JA936SGkg');
    // A reader takes a piece's id from the manifest; this is how the computer that uploads it names it.
    expect(tagOf(ID_KEY, ARTIFACT_LABELS.object(ARTIFACT, VERSION, 'device-1', 0))).toBe('aivdovQn1rTt4doFaZSBpg');
  });

  it('seals pieces: the number in the nonce, the header bound, the tag last', () => {
    expect(createHash('sha256').update(PLAIN).digest('hex')).toBe('e30b7691b46a0f9103c60e75331735f184c9e986850a1e87394871778ad0255a');
    expect(sealChunk(CONTENT_KEY, ARTIFACT, VERSION, 0, 1, PLAIN).toString('hex')).toBe('d792a89c39e7a5d2a8452f76ce8b96028a9641341ee700cdd274');
    expect(sealChunk(CONTENT_KEY, ARTIFACT, VERSION, 1, 2, Buffer.from('piece two')).toString('hex')).toBe('38e2b177ba7be7d226a514756741f20243ac28d868c1d68a27');
    expect(sealChunk(CONTENT_KEY, ARTIFACT, VERSION, 0, 1, Buffer.alloc(0)).toString('hex')).toBe('b138c86ad0277be0b32b01cad6d3e18e');
    // A piece opened with another number or count, or under another version, is refused.
    const sealed = Buffer.from('d792a89c39e7a5d2a8452f76ce8b96028a9641341ee700cdd274', 'hex');
    expect(openChunk(CONTENT_KEY, ARTIFACT, VERSION, 0, 1, sealed).toString('utf8')).toBe('# Week 51\n');
    expect(() => openChunk(CONTENT_KEY, ARTIFACT, VERSION, 0, 2, sealed)).toThrow();
    expect(() => openChunk(CONTENT_KEY, ARTIFACT, VERSION, 1, 1, sealed)).toThrow();
    expect(() => openChunk(CONTENT_KEY, ARTIFACT, ARTIFACT, 0, 1, sealed)).toThrow();
  });

  it('seals the record as every held record is, and the body reads as a held artifact', () => {
    const recordId = tagOf(ID_KEY, ARTIFACT_LABELS.record(ARTIFACT));
    expect(sealWith(ADK, 'record', recordId, 1, Buffer.from(JSON.stringify(body), 'utf8'), SALT)).toBe(SEALED_RECORD);
    const opened = asHeldArtifact(openRecord(ADK, SEALED_RECORD, 'record', recordId, 1));
    expect(opened).toEqual(body);
    const manifest = opened!.manifests[VERSION]!;
    const piece = sealChunk(Buffer.from(manifest.key, 'base64'), ARTIFACT, VERSION, 0, 1, PLAIN);
    expect(piece.length).toBe(manifest.objects[0]!.bytes);
  });
});
