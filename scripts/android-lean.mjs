/**
 * INSTALAÇÃO RÁPIDA NO ANDROID (LPS Vendas, LPS Loja e LPS Kwanza).
 *
 * As apps saíam em modo «debug»: ~7–10 MB de código Java por otimizar, em vários blocos, que cada
 * telemóvel tem de verificar ao instalar, e sem as otimizações do Android a correr.
 *
 *   • applyAndroidRelease(): build `release`, só com o código usado (R8, sem mudar nomes) e só com as
 *     bibliotecas dos processadores dos telemóveis (ARM). A assinatura é a MESMA chave de sempre —
 *     com outra, o Android recusava instalar por cima da versão anterior;
 *   • leanWww(): tira da pasta `www` o que só serve o site (ficheiros do Cloudflare, imagens para
 *     partilha, vídeos HD) e que a app nunca pede.
 */
import fs from 'node:fs';
import path from 'node:path';

const say = (m) => process.stdout.write(`  ${m}\n`);

const KEEP = `
# ── LPS ── (nomes intactos: os erros continuam legíveis e a reflexão dos plugins funciona)
-dontobfuscate
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keep class com.getcapacitor.** { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keep class com.ndombaxi.** { *; }
-keep class com.lpsvendas.** { *; }
-keep class com.codetrixstudio.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class net.sqlcipher.** { *; }
-keep class net.zetetic.** { *; }
-keep class org.apache.cordova.** { *; }
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-dontwarn **
`;

export function applyAndroidRelease(androidDir, log = say) {
  const app = path.join(androidDir, 'app');
  const gradlePath = path.join(app, 'build.gradle');
  let g = fs.readFileSync(gradlePath, 'utf-8');
  if (!g.includes('LPS: instalação rápida')) {
    g += `
// LPS: instalação rápida (scripts/android-lean.mjs)
android {
    signingConfigs {
        lps {
            // Caminho DIRETO à chave do repositório. Copiá-la para ~/.android não chegava: nos servidores do
            // GitHub o Android procura noutra pasta (~/.config/.android), criava uma chave nova em cada build
            // e os telemóveis recusavam todas as atualizações por cima da versão instalada.
            storeFile file("\${rootDir}/../../mobile-shell/keystore/debug.keystore")
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    defaultConfig {
        ndk { abiFilters 'arm64-v8a', 'armeabi-v7a' }
    }
    buildTypes {
        release {
            signingConfig signingConfigs.lps
            minifyEnabled true
            proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro', 'proguard-lps.pro'
        }
    }
    lint { checkReleaseBuilds false }
}
`;
    fs.writeFileSync(gradlePath, g);
  }
  fs.writeFileSync(path.join(app, 'proguard-lps.pro'), KEEP);
  log('instalação rápida: build release (R8), só ARM, mesma assinatura');
}

/** Só servem o site; saem se nada na app os mencionar. */
const SITE_ONLY = /^(_headers|_redirects|_routes\.json|_worker\.js|robots\.txt|sitemap\.xml|og-image\.png|privacidade\.html|app-icon[\w-]*\.png|favicon[\w-]*\.(png|ico)|logo-horizontal\.png|logo\.svg|logo-mark\.png)$/;

const walk = (d, out = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
};

export function leanWww(dir, log = say) {
  const files = walk(dir);
  const text = files.filter((f) => /\.(js|css|html|json|webmanifest)$/.test(f) && !/_worker\.js$|_routes\.json$/.test(f))
    .map((f) => fs.readFileSync(f, 'utf-8')).join('\n');
  let bytes = 0; const out = [];
  for (const f of files) {
    const rel = path.relative(dir, f).replace(/\\/g, '/');
    const name = path.basename(f);
    const hd = /^media\/login-[a-z]+-hd\.mp4$/.test(rel); // a entrada usa sempre a versão leve (sd)
    const config = /^(_headers|_redirects|_routes\.json|_worker\.js)$/.test(rel);
    if (!hd && !config && !(rel === name && SITE_ONLY.test(name) && !text.includes(name))) continue;
    bytes += fs.statSync(f).size; out.push(rel); fs.rmSync(f);
  }
  log(`app leve: saíram ${out.length} ficheiros só do site (${(bytes / 1e6).toFixed(1)} MB): ${out.join(', ')}`);
}

/** A Caixa usa os vídeos de entrada da Gestão (iguais), em vez de levar outra cópia. */
export function shareLoginVideos(www, log = say) {
  const media = path.join(www, 'caixa', 'media');
  if (!fs.existsSync(media)) return;
  const shared = path.join(www, 'gestao', 'media');
  const vids = fs.readdirSync(media);
  if (!vids.every((v) => fs.existsSync(path.join(shared, v)) && fs.readFileSync(path.join(shared, v)).equals(fs.readFileSync(path.join(media, v))))) return;
  let n = 0;
  for (const f of walk(path.join(www, 'caixa')).filter((x) => x.endsWith('.js'))) {
    const s = fs.readFileSync(f, 'utf-8');
    const t = s.replace(/(?<!gestao\/)media\/login-/g, () => { n++; return '../gestao/media/login-'; });
    if (t !== s) fs.writeFileSync(f, t);
  }
  if (!n) {
    const usa = walk(path.join(www, 'caixa')).some((x) => /\.(js|css|html)$/.test(x) && /login-(tech|bg)/.test(fs.readFileSync(x, 'utf-8')));
    if (usa) { log('vídeos de entrada: caminho desconhecido na Caixa — ficam as duas cópias'); return; }
  }
  fs.rmSync(media, { recursive: true });
  log(`vídeos de entrada: uma só cópia para a Gestão e a Caixa (${n} ligações)`);
}
