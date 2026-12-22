import net, { type AddressInfo, type Server, type Socket } from 'node:net';
import { MailService } from './mail.service';

/** Servidor SMTP mínimo: aceita login e guarda o que recebe, como um servidor de e-mail real. */
function smtpServer(): Promise<{ srv: Server; port: number; got: { from: string; to: string[]; data: string }[] }> {
  const got: { from: string; to: string[]; data: string }[] = [];
  const srv = net.createServer((s: Socket) => {
    let from = ''; let to: string[] = []; let data = ''; let inData = false; let auth = 0; let buf = '';
    s.write('220 teste ESMTP\r\n');
    s.on('error', () => undefined);
    s.on('data', (c) => {
      buf += c.toString('utf8');
      for (let i = buf.indexOf('\r\n'); i >= 0; i = buf.indexOf('\r\n')) {
        const l = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (l === '.') { inData = false; got.push({ from, to, data }); data = ''; to = []; s.write('250 aceite\r\n'); } else data += `${l}\n`; continue; }
        if (auth > 0) { auth -= 1; s.write(auth ? '334 UGFzc3dvcmQ6\r\n' : '235 ok\r\n'); continue; }
        if (/^EHLO/i.test(l)) s.write('250-teste\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        else if (/^AUTH PLAIN .+/i.test(l)) s.write('235 ok\r\n');
        else if (/^AUTH PLAIN/i.test(l)) { auth = 1; s.write('334 \r\n'); }
        else if (/^AUTH LOGIN/i.test(l)) { auth = 2; s.write('334 VXNlcm5hbWU6\r\n'); }
        else if (/^MAIL FROM:/i.test(l)) { from = l.slice(10); s.write('250 ok\r\n'); }
        else if (/^RCPT TO:/i.test(l)) { to.push(l.slice(8)); s.write('250 ok\r\n'); }
        else if (/^DATA/i.test(l)) { inData = true; s.write('354 envie\r\n'); }
        else if (/^QUIT/i.test(l)) { s.end('221 adeus\r\n'); } else s.write('250 ok\r\n');
      }
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, port: (srv.address() as AddressInfo).port, got })));
}

describe('envio de e-mail por SMTP (nodemailer)', () => {
  const env = { ...process.env };
  afterEach(() => { process.env = { ...env }; });

  it('a mensagem chega ao servidor, com destinatário, assunto, texto e HTML', async () => {
    const { srv, port, got } = await smtpServer();
    Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false', SMTP_USER: 'loja@exemplo.ao', SMTP_PASS: 'segredo', SMTP_FROM: 'LPS Vendas <loja@exemplo.ao>' });
    const mail = new MailService({ mailConfig: { findFirst: async () => null } } as never, { get: () => 'x'.repeat(40) } as never);
    await mail.send('ana@cliente.ao', 'Recuperação de senha', 'Olá Ana, o seu código é 482913.');
    expect(got).toHaveLength(1);
    expect(got[0].to).toEqual([expect.stringContaining('ana@cliente.ao')]);
    expect(got[0].data).toMatch(/^From: LPS Vendas <loja@exemplo\.ao>/m);
    expect(got[0].data).toMatch(/Content-Type: multipart\/alternative/);
    expect(got[0].data).toContain('482913');
    await new Promise((r) => srv.close(r));
  });
});
