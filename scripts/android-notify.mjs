/**
 * Notificações do sistema nas apps Android (LPS Vendas, LPS Loja e LPS Kwanza), como as do
 * Facebook: título com o nome da app, ícone da app, «Tens uma nova mensagem/notificação».
 * A WebView do Capacitor não tem Web Push nem `new Notification()`, por isso a página chama o
 * plugin nativo `LpsNotify` (ver apps/<app>/src/pushClient.ts → localNotify).
 *
 * Aplicado DEPOIS de `cap add/sync android` (a pasta android/ é gerada):
 *   import { applyAndroidNotify } from '../../../scripts/android-notify.mjs';
 *   applyAndroidNotify(path.join(shell, 'android'));
 */
import fs from 'node:fs';
import path from 'node:path';

function findMainActivity(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { const r = findMainActivity(p); if (r) return r; }
    else if (e.name === 'MainActivity.java') return p;
  }
  return null;
}

const plugin = (pkg) => `package ${pkg};

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.BitmapFactory;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Notificação do sistema com o nome e o ícone da app (mensagens e avisos novos). */
@CapacitorPlugin(name = "LpsNotify")
public class LpsNotify extends Plugin {
    private static final String CHANNEL = "lps_mensagens";
    private int seq = 1;

    private void channel() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(CHANNEL) != null) return;
        NotificationChannel c = new NotificationChannel(CHANNEL, "Mensagens e notificações", NotificationManager.IMPORTANCE_HIGH);
        c.enableVibration(true);
        nm.createNotificationChannel(c);
    }

    /** Android 13+: pede a autorização das notificações (uma vez). */
    @PluginMethod
    public void requestPermission(PluginCall call) {
        channel();
        if (Build.VERSION.SDK_INT >= 33 && getActivity() != null
                && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 4242);
        }
        call.resolve();
    }

    @PluginMethod
    public void show(PluginCall call) {
        channel();
        Context ctx = getContext();
        String title = call.getString("title", "LPS Vendas");
        String body = call.getString("body", "");
        Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        PendingIntent pi = null;
        if (open != null) {
            open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        }
        int icon = ctx.getApplicationInfo().icon;
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(icon)
            .setLargeIcon(BitmapFactory.decodeResource(ctx.getResources(), icon))
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL);
        if (pi != null) b.setContentIntent(pi);
        try { NotificationManagerCompat.from(ctx).notify(seq++, b.build()); } catch (SecurityException ignored) { /* sem autorização */ }
        call.resolve();
    }
}
`;

export function applyAndroidNotify(androidDir, log = (m) => process.stdout.write(`  ${m}\n`)) {
  const main = path.join(androidDir, 'app', 'src', 'main');
  const activityPath = findMainActivity(path.join(main, 'java'));
  if (!activityPath) throw new Error('MainActivity.java não encontrada');
  let activity = fs.readFileSync(activityPath, 'utf-8');
  const pkg = /package\s+([\w.]+);/.exec(activity)?.[1];
  if (!pkg) throw new Error('pacote da MainActivity não encontrado');
  fs.writeFileSync(path.join(path.dirname(activityPath), 'LpsNotify.java'), plugin(pkg));
  if (!activity.includes('registerPlugin(LpsNotify.class)')) {
    // Tem de ser registado antes do super.onCreate (Capacitor 6); o LpsUpdater já criou o onCreate.
    if (!/super\.onCreate\(savedInstanceState\);/.test(activity)) {
      activity = activity.replace(/public class MainActivity extends BridgeActivity\s*\{\s*\}/, `public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
    }
}`);
    }
    activity = activity.replace('super.onCreate(savedInstanceState);', 'registerPlugin(LpsNotify.class);\n        super.onCreate(savedInstanceState);');
    if (!activity.includes('registerPlugin(LpsNotify.class)')) throw new Error('não foi possível registar o LpsNotify na MainActivity');
    fs.writeFileSync(activityPath, activity);
  }
  const manifestPath = path.join(main, 'AndroidManifest.xml');
  let manifest = fs.readFileSync(manifestPath, 'utf-8');
  const perm = '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />';
  if (!manifest.includes(perm)) manifest = manifest.replace('</manifest>', `    ${perm}\n</manifest>`);
  fs.writeFileSync(manifestPath, manifest);
  log(`notificações do sistema: plugin LpsNotify (${pkg})`);
}
