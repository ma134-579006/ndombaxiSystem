/**
 * ATUALIZAÇÃO AUTOMÁTICA NO ANDROID (regra permanente do produto).
 *
 * Usado pelos `patch-android.mjs` das apps Android (LPS Vendas, LPS Loja e LPS
 * Kwanza), DEPOIS do `cap add/sync android` — a pasta `android/` é gerada no CI.
 *
 * Acrescenta ao projeto nativo:
 *   • plugin `LpsUpdater` (Capacitor): descarrega o APK oficial com PROGRESSO
 *     (bytes recebidos / total → a barra 0–100 % da app) e abre o instalador do
 *     sistema. Só aceita APKs das releases oficiais do GitHub (https);
 *   • `LpsDescarga`: a descarga continua de onde parou quando a internet cai (também depois de
 *     fechar a app), em vez de recomeçar do princípio;
 *   • `LpsUpdateReceiver`: quando o Android acaba de instalar a versão nova
 *     (MY_PACKAGE_REPLACED), volta a ABRIR a app. Do Android 10 em diante o sistema só deixa se a
 *     pessoa tiver ligado «Aparecer sobre outras apps» (pede-se uma vez, com a razão à vista); sem
 *     isso fica um aviso «Atualizado — toque para abrir»;
 *   • manifesto: REQUEST_INSTALL_PACKAGES, o recetor e o FileProvider com a
 *     pasta de cache (onde fica o APK descarregado).
 *
 * Android 12+: a partir da 2.ª atualização instala sem nenhum toque (a app já se instalou a si própria uma
 * vez). Até ao 11 o sistema exige sempre um toque em «Instalar» — não há forma legítima de o evitar.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Releases oficiais: o único sítio de onde a app aceita instalar. */
export const OFFICIAL_RELEASES = 'https://github.com/ma134-579006/ndombaxiSystem/releases/download/';

function findMainActivity(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findMainActivity(p); if (r) return r; }
    else if (e.name === 'MainActivity.java') return p;
  }
  return null;
}

/** A descarga que não desiste. Java puro (sem Android), para se provar no CI: scripts/android-descarga.test.mjs. */
export const descarga = (pkg) => `package ${pkg};

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Traz um ficheiro até ao fim, por mais que a internet falhe: continua sempre de onde parou. */
class LpsDescarga {
    interface Andamento { void em(long recebido, long total); }
    /** O ficheiro publicado já não é este: não adianta insistir. */
    static class Mudou extends Exception { Mudou(String m) { super(m); } }

    private final String[] sitios;
    private final long pausa;
    LpsDescarga(String[] sitios, long pausa) { this.sitios = sitios; this.pausa = pausa; }

    static String sha256(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) { byte[] b = new byte[65536]; int n; while ((n = in.read(b)) != -1) md.update(b, 0, n); }
        StringBuilder hex = new StringBuilder(); for (byte x : md.digest()) hex.append(String.format("%02x", x)); return hex.toString();
    }

    /** Só desiste depois de 8 tentativas seguidas sem receber nada; o que já chegou fica guardado para a próxima. */
    void baixar(String url, File destino, String sha, long esperado, Andamento a) throws Exception {
        if (destino.exists() && sha.equalsIgnoreCase(sha256(destino))) return;
        destino.delete();
        File parte = new File(destino.getPath() + ".parte");
        int vazias = 0;
        while (true) {
            long antes = parte.length();
            try {
                if (!(esperado > 0 && antes == esperado)) resto(url, parte, esperado, a);
                if (sha.equalsIgnoreCase(sha256(parte))) {
                    if (!parte.renameTo(destino)) throw new Mudou("Não foi possível guardar a atualização (espaço?)");
                    a.em(destino.length(), destino.length()); return;
                }
                parte.delete(); throw new Mudou("O ficheiro descarregado não é o oficial (verificação falhou)");
            } catch (Mudou e) { throw e; }
            catch (Exception e) {
                vazias = parte.length() > antes ? 0 : vazias + 1;
                if (vazias >= 8) throw e;
                Thread.sleep(Math.min(15 * pausa, pausa * (vazias + 1)));
            }
        }
    }

    private void resto(String url, File parte, long esperado, Andamento a) throws Exception {
        long tinha = parte.length(); String atual = url; HttpURLConnection c = null; int code = 0;
        try {
            // Seguir os redirecionamentos do GitHub (releases → servidor de ficheiros), só https e só do GitHub.
            for (int salto = 0; salto < 6; salto++) {
                c = (HttpURLConnection) new URL(atual).openConnection();
                c.setInstanceFollowRedirects(false); c.setConnectTimeout(20000); c.setReadTimeout(30000);
                if (tinha > 0) c.setRequestProperty("Range", "bytes=" + tinha + "-");
                code = c.getResponseCode();
                if (code < 300 || code >= 400) break;
                String loc = c.getHeaderField("Location"); c.disconnect();
                if (loc == null || !loc.startsWith("https://")) throw new Mudou("Redirecionamento inválido");
                String host = new URL(loc).getHost().toLowerCase(); boolean certo = false;
                for (String s : sitios) if (host.equals(s) || host.endsWith("." + s)) certo = true;
                if (!certo) throw new Mudou("Redirecionamento não oficial");
                atual = loc;
            }
            if (code == 416) { parte.delete(); throw new Exception("A recomeçar a descarga"); }
            if (code != 200 && code != 206) throw new Exception("HTTP " + code);
            String faixa = c.getHeaderField("Content-Range");
            boolean retoma = code == 206 && faixa != null && faixa.startsWith("bytes " + tinha + "-");
            if (code == 206 && !retoma) { parte.delete(); throw new Exception("A recomeçar a descarga"); }
            // (getContentLengthLong só existe no Android 7+; a app suporta o 6.)
            long falta = -1; try { falta = Long.parseLong(c.getHeaderField("Content-Length")); } catch (Exception ignored) { }
            long recebido = retoma ? tinha : 0, total = falta > 0 ? recebido + falta : esperado, dito = 0;
            if (esperado > 0 && total > 0 && total != esperado) { parte.delete(); throw new Mudou("A versão publicada mudou. A verificar outra vez…"); }
            try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(parte, retoma)) {
                byte[] b = new byte[65536]; int n;
                while ((n = in.read(b)) != -1) {
                    out.write(b, 0, n); recebido += n;
                    long agora = System.currentTimeMillis();
                    if (agora - dito > 150) { dito = agora; a.em(recebido, total); }
                }
            }
            if (total > 0 && recebido != total) throw new Exception("Ligação interrompida");
            a.em(recebido, total > 0 ? total : recebido);
        } finally { if (c != null) c.disconnect(); }
    }
}
`;

const plugin = (pkg) => `package ${pkg};

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.ByteArrayOutputStream;
import org.json.JSONObject;

/** Atualização automática: descarrega o APK oficial com progresso e abre o instalador. */
@CapacitorPlugin(name = "LpsUpdater")
public class LpsUpdater extends Plugin {
    private static final String OFFICIAL = "${OFFICIAL_RELEASES}";
    /** API oficial: Render primeiro (principal); o Railway é a reserva. */
    private static final String[] APIS = {
        "https://ndombaxi-api-bwwr.onrender.com",
        "https://api-production-eb240263.up.railway.app"
    };

    /** Plataforma desta app, deduzida do PACOTE (nunca da página). */
    private String platform() {
        String pkg = getContext().getPackageName();
        if ("com.lpsvendas.loja".equals(pkg)) return "android-loja";
        if ("com.lpsvendas.kwanza".equals(pkg)) return "android-kwanza";
        return "android";
    }

    private static int cmp(String a, String b) {
        String[] pa = a.split("[.]"), pb = b.split("[.]");
        for (int i = 0; i < Math.max(pa.length, pb.length); i++) {
            int x = 0, y = 0;
            try { x = i < pa.length ? Integer.parseInt(pa[i].replaceAll("[^0-9]", "")) : 0; } catch (Exception ignored) { }
            try { y = i < pb.length ? Integer.parseInt(pb[i].replaceAll("[^0-9]", "")) : 0; } catch (Exception ignored) { }
            if (x != y) return x < y ? -1 : 1;
        }
        return 0;
    }

    /** Pergunta à API oficial qual é a versão publicada desta app. */
    private JSONObject fetchRelease() throws Exception {
        Exception last = null;
        for (String base : APIS) {
            HttpURLConnection h = null;
            try {
                h = (HttpURLConnection) new URL(base + "/downloads/latest?chave=1&platform=" + platform()).openConnection();
                h.setConnectTimeout(15000);
                h.setReadTimeout(15000);
                h.setRequestProperty("Accept", "application/json");
                if (h.getResponseCode() != 200) throw new Exception("HTTP " + h.getResponseCode());
                ByteArrayOutputStream bo = new ByteArrayOutputStream();
                try (InputStream in = h.getInputStream()) {
                    byte[] b = new byte[8192]; int n;
                    while ((n = in.read(b)) != -1) bo.write(b, 0, n);
                }
                return new JSONObject(bo.toString("UTF-8"));
            } catch (Exception e) {
                last = e;
            } finally {
                if (h != null) h.disconnect();
            }
        }
        throw last == null ? new Exception("Sem resposta do servidor") : last;
    }
    private volatile boolean busy = false;

    /** A app abriu: o aviso «Atualização instalada» já não faz falta. */
    @Override
    public void load() {
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(LpsUpdateReceiver.AVISO);
        } catch (Exception ignored) { }
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(this::pedirReabrir, 4000);
    }

    /**
     * Android 10+: o sistema só deixa a app voltar a abrir sozinha depois de se atualizar se a pessoa tiver ligado «Aparecer
     * sobre outras apps». Pede-se UMA vez, e só a quem já teve de a abrir à mão depois de uma atualização.
     */
    private void pedirReabrir() {
        try {
            if (Build.VERSION.SDK_INT < 29 || Settings.canDrawOverlays(getContext()) || getActivity() == null || getActivity().isFinishing()) return;
            android.content.SharedPreferences sp = getContext().getSharedPreferences("lps_atualizacao", 0);
            if (!sp.getBoolean("aberta_a_mao", false) || sp.getBoolean("pedido", false)) return;
            sp.edit().putBoolean("pedido", true).apply();
            CharSequence nome = getContext().getApplicationInfo().loadLabel(getContext().getPackageManager());
            new android.app.AlertDialog.Builder(getActivity())
                .setTitle("Abrir sozinha depois de atualizar")
                .setMessage("O " + nome + " atualiza-se sozinho, mas este Android só o deixa voltar a abrir se ligar «Aparecer sobre outras apps» para ele. É só desta vez.")
                .setPositiveButton("Ligar", (d, w) -> {
                    try { getContext().startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (Exception ignored) { }
                })
                .setNegativeButton("Agora não", null).show();
        } catch (Exception ignored) { /* nunca impede ninguém de trabalhar */ }
    }

    /** O APK descarregado está assinado com a mesma chave da app instalada? (na dúvida, deixa o Android decidir) */
    @SuppressWarnings("deprecation")
    private boolean sameSigner(File apk) {
        try {
            android.content.pm.PackageManager pm = getContext().getPackageManager();
            int flag = android.content.pm.PackageManager.GET_SIGNATURES;
            android.content.pm.PackageInfo novo = pm.getPackageArchiveInfo(apk.getAbsolutePath(), flag);
            android.content.pm.PackageInfo atual = pm.getPackageInfo(getContext().getPackageName(), flag);
            if (novo == null || novo.signatures == null || novo.signatures.length == 0 || atual.signatures == null) return true;
            return novo.signatures[0].equals(atual.signatures[0]);
        } catch (Exception e) { return true; }
    }

    @PluginMethod
    public void canInstall(PluginCall call) {
        JSObject r = new JSObject();
        r.put("allowed", Build.VERSION.SDK_INT < Build.VERSION_CODES.O
            || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(r);
    }

    /** Abre a definição «Instalar apps desconhecidas» desta app (Android 8+). */
    @PluginMethod
    public void openInstallPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    /**
     * Instala a versão publicada. Tudo o que importa (versão, endereço, SHA-256,
     * tamanho) é obtido AQUI, no nativo, da API oficial — nada vem da página.
     */
    @PluginMethod
    public void install(PluginCall call) {
        if (busy) { call.reject("Já está a descarregar"); return; }
        busy = true;
        new Thread(() -> {
            try {
                JSONObject rel = fetchRelease();
                final String url = rel.optString("downloadUrl", "");
                final String sha = rel.optString("sha256", "");
                final long expected = rel.optLong("fileSize", 0L);
                String installed = getContext().getPackageManager()
                    .getPackageInfo(getContext().getPackageName(), 0).versionName;
                if (!platform().equals(rel.optString("platform", ""))) throw new Exception("Resposta de outra plataforma");
                if (installed != null && cmp(installed, rel.optString("version", "0")) >= 0) throw new Exception("Já está na versão mais recente");
                if (!url.startsWith(OFFICIAL) || !url.endsWith(".apk") || url.contains("..")) throw new Exception("Endereço de atualização não oficial");
                if (!sha.matches("[0-9a-fA-F]{64}")) throw new Exception("A versão publicada ainda não tem verificação (SHA-256)");
                File dir = new File(getContext().getCacheDir(), "updates");
                if (!dir.exists()) dir.mkdirs();
                // Só sai o que é de outras versões: o que já chegou desta continua a servir.
                String nome = "lps-" + rel.optString("version", "").replaceAll("[^0-9.]", "") + "-" + sha.substring(0, 8).toLowerCase();
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) if (!f.getName().startsWith(nome)) f.delete();
                File apk = new File(dir, nome + ".apk");
                // Integridade: o SHA-256 publicado pelo GitHub tem de bater certo (senão LpsDescarga rejeita).
                new LpsDescarga(new String[] { "github.com", "githubusercontent.com" }, 2000).baixar(url, apk, sha, expected, (recebido, total) -> {
                    JSObject p = new JSObject();
                    p.put("received", recebido);
                    p.put("total", total > 0 ? total : expected);
                    notifyListeners("progress", p);
                });

                // Assinatura diferente da instalada: o Android recusaria SEMPRE (e sem dizer nada) — avisa-se já.
                if (!sameSigner(apk)) throw new Exception("Só desta vez: desinstale esta app e volte a instalá-la em lpsvendas.com.de/baixar. As próximas atualizações serão automáticas.");

                // 1.º: instalação SILENCIOSA (Android 12+, a app atualiza-se a si
                // própria sem pedir nada). Se o sistema não deixar, o próprio
                // Android pede a confirmação; em último caso, o instalador clássico.
                boolean silenciosa = false;
                try { installViaSession(apk); silenciosa = true; } catch (Exception ignored) { /* reserva abaixo */ }
                if (!silenciosa) {
                    Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(uri, "application/vnd.android.package-archive");
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    getContext().startActivity(i);
                }
                JSObject r = new JSObject();
                r.put("ok", true);
                r.put("silent", silenciosa);
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "Falha ao descarregar" : e.getMessage());
            } finally {
                busy = false;
            }
        }).start();
    }

    /**
     * PackageInstaller com USER_ACTION_NOT_REQUIRED: no Android 12+ uma app que
     * já foi instalada por si própria atualiza-se SEM nenhum toque. Na primeira
     * vez (app instalada pelo navegador) o sistema pede uma confirmação única —
     * o recetor LpsInstallStatus mostra-a logo.
     */
    private void installViaSession(File apk) throws Exception {
        android.content.pm.PackageInstaller pi = getContext().getPackageManager().getPackageInstaller();
        android.content.pm.PackageInstaller.SessionParams sp =
            new android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        sp.setAppPackageName(getContext().getPackageName());
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            sp.setRequireUserAction(android.content.pm.PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
        }
        sp.setSize(apk.length());
        int id = pi.createSession(sp);
        android.content.pm.PackageInstaller.Session s = pi.openSession(id);
        try {
            try (InputStream in = new java.io.FileInputStream(apk);
                 java.io.OutputStream out = s.openWrite("lps-update", 0, apk.length())) {
                byte[] b = new byte[65536];
                int n;
                while ((n = in.read(b)) != -1) out.write(b, 0, n);
                s.fsync(out);
            }
            Intent st = new Intent(getContext(), LpsInstallStatus.class);
            st.putExtra("apk", apk.getAbsolutePath());
            int flags = android.app.PendingIntent.FLAG_UPDATE_CURRENT
                | (android.os.Build.VERSION.SDK_INT >= 31 ? android.app.PendingIntent.FLAG_MUTABLE : 0);
            android.app.PendingIntent pend = android.app.PendingIntent.getBroadcast(getContext(), id, st, flags);
            s.commit(pend.getIntentSender());
        } catch (Exception e) {
            try { s.abandon(); } catch (Exception ignored) { }
            throw e;
        } finally {
            s.close();
        }
    }
}
`;

const installStatus = (pkg) => `package ${pkg};

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import androidx.core.content.FileProvider;
import java.io.File;

/**
 * Resultado da instalação silenciosa:
 *  • o sistema pede confirmação (1.ª vez) → mostra-a já;
 *  • falhou (assinatura, espaço, política do aparelho…) → abre o instalador
 *    clássico com o mesmo ficheiro já verificado — nunca fica parado.
 */
public class LpsInstallStatus extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        int st = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
        // Sucesso, ou a pessoa cancelou a confirmação: não reabre nada (sem ciclos).
        if (st == PackageInstaller.STATUS_SUCCESS || st == PackageInstaller.STATUS_FAILURE_ABORTED) return;
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm == null) return;
            confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { context.startActivity(confirm); } catch (Exception ignored) { }
            return;
        }
        String path = intent.getStringExtra("apk");
        if (path == null) return;
        File apk = new File(path);
        if (!apk.exists()) return;
        try {
            Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW);
            i.setDataAndType(uri, "application/vnd.android.package-archive");
            i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(i);
        } catch (Exception ignored) { }
    }
}
`;

const receiver = (pkg) => `package ${pkg};

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Depois de o Android instalar a versão nova, volta a abrir a app sozinho. */
public class LpsUpdateReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) return;
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        try { context.startActivity(launch); } catch (Exception ignored) { /* fica o aviso */ }
        // Android 10+: uma app em segundo plano só se abre sozinha com «Aparecer sobre outras apps» (e o sistema
        // não dá erro). Sem este aviso a app fechava para atualizar e a pessoa não sabia que já podia voltar;
        // se ela abrir mesmo sozinha, o aviso sai logo (LpsUpdater.load).
        if (android.os.Build.VERSION.SDK_INT >= 29) {
            if (!android.provider.Settings.canDrawOverlays(context)) context.getSharedPreferences("lps_atualizacao", 0).edit().putBoolean("aberta_a_mao", true).apply();
            avisar(context, launch);
        }
    }

    static final int AVISO = 7301;
    private static void avisar(Context context, Intent launch) {
        try {
            android.app.NotificationManager nm = (android.app.NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            nm.createNotificationChannel(new android.app.NotificationChannel("lps_atualizacao", "Atualizações", android.app.NotificationManager.IMPORTANCE_HIGH));
            android.app.PendingIntent abrir = android.app.PendingIntent.getActivity(context, AVISO, launch,
                android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);
            CharSequence nome = context.getApplicationInfo().loadLabel(context.getPackageManager());
            nm.notify(AVISO, new android.app.Notification.Builder(context, "lps_atualizacao")
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(nome + " atualizado").setContentText("Toque para abrir a versão nova.")
                .setContentIntent(abrir).setAutoCancel(true).build());
        } catch (Exception ignored) { /* sem autorização de avisos */ }
    }
}
`;

/** Aplica tudo ao projeto `android/` de uma shell Capacitor. */
export function applyAndroidAutoUpdate(androidDir, log = (m) => process.stdout.write(`  ${m}\n`)) {
  const main = path.join(androidDir, 'app', 'src', 'main');
  const activityPath = findMainActivity(path.join(main, 'java'));
  if (!activityPath) throw new Error('MainActivity.java não encontrada');
  let activity = fs.readFileSync(activityPath, 'utf-8');
  const pkg = /package\s+([\w.]+);/.exec(activity)?.[1];
  if (!pkg) throw new Error('pacote da MainActivity não encontrado');
  const javaDir = path.dirname(activityPath);
  fs.writeFileSync(path.join(javaDir, 'LpsDescarga.java'), descarga(pkg));
  fs.writeFileSync(path.join(javaDir, 'LpsUpdater.java'), plugin(pkg));
  fs.writeFileSync(path.join(javaDir, 'LpsUpdateReceiver.java'), receiver(pkg));
  fs.writeFileSync(path.join(javaDir, 'LpsInstallStatus.java'), installStatus(pkg));

  // O plugin local tem de ser registado ANTES do super.onCreate (Capacitor 6).
  if (!activity.includes('registerPlugin(LpsUpdater.class)')) {
    if (/super\.onCreate\(savedInstanceState\);/.test(activity)) {
      activity = activity.replace('super.onCreate(savedInstanceState);', 'registerPlugin(LpsUpdater.class);\n        super.onCreate(savedInstanceState);');
    } else {
      activity = activity.replace(/public class MainActivity extends BridgeActivity\s*\{\s*\}/, `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(LpsUpdater.class);
        super.onCreate(savedInstanceState);
    }
}`);
    }
    if (!activity.includes('registerPlugin(LpsUpdater.class)')) throw new Error('não foi possível registar o LpsUpdater na MainActivity');
    fs.writeFileSync(activityPath, activity);
  }

  const manifestPath = path.join(main, 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf-8');
  const perm = '<uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />';
  if (!manifest.includes(perm)) manifest = manifest.replace('</manifest>', `    ${perm}\n</manifest>`);
  // Android 12+: atualizar-se a si própria sem pedir nada ao utilizador.
  const silent = '<uses-permission android:name="android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION" />';
  if (!manifest.includes(silent)) manifest = manifest.replace('</manifest>', `    ${silent}\n</manifest>`);
  // Android 10+: voltar a abrir sozinha depois de se atualizar (só vale se a pessoa a ligar).
  const reabrir = '<uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />';
  if (!manifest.includes(reabrir)) manifest = manifest.replace('</manifest>', `    ${reabrir}\n</manifest>`);
  if (!manifest.includes('LpsInstallStatus')) {
    manifest = manifest.replace(/<\/application>/, `    <receiver android:name=".LpsInstallStatus" android:exported="false" />
    </application>`);
  }
  if (!manifest.includes('LpsUpdateReceiver')) {
    manifest = manifest.replace(/<\/application>/, `    <receiver android:name=".LpsUpdateReceiver" android:exported="false">
            <intent-filter>
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
    </application>`);
  }
  // FileProvider (o template do Capacitor já o traz; garante-se se faltar).
  if (!manifest.includes('androidx.core.content.FileProvider')) {
    manifest = manifest.replace(/<\/application>/, `    <provider android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider" android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS" android:resource="@xml/file_paths" />
        </provider>
    </application>`);
  }
  fs.writeFileSync(manifestPath, manifest);

  const xmlDir = path.join(main, 'res', 'xml');
  fs.mkdirSync(xmlDir, { recursive: true });
  const fp = path.join(xmlDir, 'file_paths.xml');
  let paths = fs.existsSync(fp) ? fs.readFileSync(fp, 'utf-8') : '<?xml version="1.0" encoding="utf-8"?>\n<paths xmlns:android="http://schemas.android.com/apk/res/android">\n</paths>\n';
  if (!paths.includes('name="lps_updates"')) paths = paths.replace('</paths>', '    <cache-path name="lps_updates" path="updates/" />\n</paths>');
  fs.writeFileSync(fp, paths);
  log(`atualização automática: plugin LpsUpdater + reabrir após instalar (${pkg})`);
}
