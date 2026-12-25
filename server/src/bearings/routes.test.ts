import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { WebSocketServer } from 'ws';
import { attachBearings } from './routes.ts';
import type { BearingsService } from './service.ts';

class Window extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  readonly got: string[] = [];
  send(text: string) {
    this.got.push(text);
  }
}

function world() {
  const listeners = new Set<(json: string) => void>();
  const sockets = Object.assign(new EventEmitter(), { clients: new Set<Window>() });
  const service = { viewJson: async () => '"now"', onChange: (l: (json: string) => void) => (listeners.add(l), () => listeners.delete(l)) };
  const detach = attachBearings(sockets as unknown as WebSocketServer, service as unknown as BearingsService);
  const open = () => {
    const ws = new Window();
    sockets.clients.add(ws);
    sockets.emit('connection', ws);
    return ws;
  };
  const close = (ws: Window) => {
    ws.readyState = 3;
    sockets.clients.delete(ws);
    ws.emit('close');
  };
  return { listeners, open, close, detach };
}

describe('Bearings’ channel to the windows', () => {
  it('listens only while a window is connected, so a computer nobody looks at never works the view out', async () => {
    const { listeners, open, close, detach } = world();
    expect(listeners.size).toBe(0);
    const [one, two] = [open(), open()];
    expect(listeners.size).toBe(1);
    close(one);
    for (const push of listeners) push('"next"');
    await Promise.resolve();
    expect(two.got).toContain('{"type":"bearings","view":"next"}');
    close(two);
    expect(listeners.size).toBe(0);
    open();
    expect(listeners.size).toBe(1);
    detach();
    expect(listeners.size).toBe(0);
  });
});
