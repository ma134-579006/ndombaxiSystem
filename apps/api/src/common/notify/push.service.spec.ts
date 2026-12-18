import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'crypto';
import { encryptPush } from './push.service';

/** Decifra como o navegador (RFC 8291) — prova que o corpo cifrado segue a norma. */
function decrypt(body: Buffer, uaPrivate: ReturnType<typeof createECDH>, uaPublic: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  const secret = uaPrivate.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync('sha256', secret, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const out = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  expect(out[out.length - 1]).toBe(2); // delimitador do último registo
  return out.subarray(0, out.length - 1);
}

describe('encryptPush (Web Push aes128gcm)', () => {
  it('o navegador consegue decifrar a notificação', () => {
    const ua = createECDH('prime256v1');
    const uaPublic = ua.generateKeys();
    const auth = randomBytes(16);
    const msg = Buffer.from(JSON.stringify({ title: 'LPS Vendas', body: 'Tens uma nova mensagem' }));
    const body = encryptPush(msg, uaPublic, auth);
    expect(body.readUInt32BE(16)).toBe(4096);
    expect(body[20]).toBe(65);
    expect(decrypt(body, ua, uaPublic, auth).toString()).toBe(msg.toString());
  });
});

describe('pushEndpointOk', () => {
  it('só aceita os serviços de push dos navegadores', () => {
    const { pushEndpointOk } = jest.requireActual('./push.service') as typeof import('./push.service');
    expect(pushEndpointOk('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
    expect(pushEndpointOk('https://updates.push.services.mozilla.com/wpush/v2/x')).toBe(true);
    expect(pushEndpointOk('https://wns2-par02p.notify.windows.com/w/?token=x')).toBe(true);
    expect(pushEndpointOk('https://web.push.apple.com/abc')).toBe(true);
    expect(pushEndpointOk('https://169.254.169.254/latest')).toBe(false);
    expect(pushEndpointOk('https://fcm.googleapis.com.evil.com/x')).toBe(false);
    expect(pushEndpointOk('https://fcm.googleapis.com:8443/x')).toBe(false);
    expect(pushEndpointOk('http://fcm.googleapis.com/x')).toBe(false);
  });
});

import { samePhone } from './notify-fanout.service';
describe('samePhone (a mensagem não volta a quem a escreveu)', () => {
  it('reconhece o mesmo número com e sem indicativo', () => {
    expect(samePhone('931569224', '+244 931 569 224')).toBe(true);
    expect(samePhone('244931569224', '00244931569224')).toBe(true);
    expect(samePhone('931569224', '929705093')).toBe(false);
    expect(samePhone(null, '931569224')).toBe(false);
    expect(samePhone(null, null)).toBe(false);
  });
});
