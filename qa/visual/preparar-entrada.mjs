/** Junta numa pasta o arranque das apps (Windows/Android) e três e-mails verdadeiros, para a prova «entrada» os abrir. Uso: node qa/visual/preparar-entrada.mjs <pasta> */
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const para = path.resolve(process.argv[2]); fs.mkdirSync(para, { recursive: true });
for (const f of fs.readdirSync('apps/desktop/resources/modules/launcher')) fs.copyFileSync(`apps/desktop/resources/modules/launcher/${f}`, path.join(para, f));
fs.copyFileSync('apps/mobile-shell/launcher/update-check.js', path.join(para, 'update-check.js'));
const m = createRequire(import.meta.url)(path.resolve('apps/api/dist/common/mail/mail-template.js'));
const A = '\n\n— Equipa LPS Vendas';
fs.writeFileSync(path.join(para, 'email-aviso.html'), m.textToEmailHtml('Encomenda nova na loja online', `Olá Manuel,\n\nRecebeu uma encomenda nova.\n\nEncomenda: #1042\nCliente: Ana Domingos\nTotal: 15.400,00 Kz\n\nhttps://admin.lpsvendas.com.de/?s=orders${A}`));
fs.writeFileSync(path.join(para, 'email-codigo.html'), m.textToEmailHtml('Código de verificação', `Olá Manuel,\n\nO seu código de entrada é: 482913\n\nServe durante 10 minutos.${A}`));
fs.writeFileSync(path.join(para, 'email-alerta.html'), m.renderEmail({ title: 'O seu plano termina em 3 dias', contentHtml: '<p>Renove para continuar a vender sem paragens.</p>', kind: 'alert', signature: 'Equipa LPS Vendas' }));
console.log('pronto', fs.readdirSync(para).join(' '));
