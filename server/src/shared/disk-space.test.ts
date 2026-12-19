import { describe, expect, it } from 'vitest';
import { diskLevelOf, diskLowText, diskRose, DISK_URGENT_BYTES, DISK_WARN_BYTES } from '@kestrel/agent-contract/shared/disk-space';

const GB = 1024 ** 3;

describe('how low the disk is', () => {
  it('warns under 20 GB free and is urgent under 5 GB', () => {
    expect(diskLevelOf(DISK_WARN_BYTES)).toBe('ok');
    expect(diskLevelOf(DISK_WARN_BYTES - 1)).toBe('warn');
    expect(diskLevelOf(DISK_URGENT_BYTES)).toBe('warn');
    expect(diskLevelOf(DISK_URGENT_BYTES - 1)).toBe('urgent');
    expect(diskLevelOf(null)).toBe('ok');
  });
  it('says it in one sentence, and only when it is low', () => {
    expect(diskLowText(4.2 * GB)).toBe('Disk low: 4.2 GB free.');
    expect(diskLowText(50 * GB)).toBeNull();
    expect(diskLowText(null)).toBeNull();
  });
  it('rises only upwards', () => {
    expect(diskRose('ok', 'warn')).toBe(true);
    expect(diskRose('warn', 'urgent')).toBe(true);
    expect(diskRose('urgent', 'warn')).toBe(false);
    expect(diskRose('warn', 'warn')).toBe(false);
  });
});
