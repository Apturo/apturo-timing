import { describe, expect, it } from 'vitest';
import { parseTimyAddress } from '../src/config.js';

describe('parseTimyAddress', () => {
  it('reads network adapters and serial ports on macOS, Linux and Windows', () => {
    expect(parseTimyAddress('tcp://192.168.1.50:4001')).toEqual({ kind: 'tcp', host: '192.168.1.50', port: 4001 });
    expect(parseTimyAddress('serial:///dev/tty.usbserial-A1?baud=9600')).toEqual({ kind: 'serial', path: '/dev/tty.usbserial-A1', baudRate: 9600 });
    expect(parseTimyAddress('serial:///dev/ttyUSB0')).toEqual({ kind: 'serial', path: '/dev/ttyUSB0', baudRate: 9600 });
    expect(parseTimyAddress('serial:///COM3?baud=19200')).toEqual({ kind: 'serial', path: 'COM3', baudRate: 19200 });
  });
  it('refuses incomplete addresses', () => {
    expect(() => parseTimyAddress('tcp://192.168.1.50')).toThrow();
    expect(() => parseTimyAddress('serial:///')).toThrow();
  });
});
