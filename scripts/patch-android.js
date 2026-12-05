// Makes the Capacitor Android project work on Android TV / Google TV / Fire TV and allows http IPTV servers.
const fs = require('fs'); const path = require('path');
const root = path.join(__dirname, '..', 'android', 'app', 'src', 'main');
const mf = path.join(root, 'AndroidManifest.xml');
let x = fs.readFileSync(mf, 'utf8');
if (!x.includes('android.software.leanback')) {
  x = x.replace('<application', '<uses-feature android:name="android.software.leanback" android:required="false" />\n    <uses-feature android:name="android.hardware.touchscreen" android:required="false" />\n    <application');
}
if (!x.includes('usesCleartextTraffic')) x = x.replace('<application', '<application android:usesCleartextTraffic="true" android:banner="@drawable/banner"');
if (!x.includes('LEANBACK_LAUNCHER')) x = x.replace('<category android:name="android.intent.category.LAUNCHER" />', '<category android:name="android.intent.category.LAUNCHER" />\n                <category android:name="android.intent.category.LEANBACK_LAUNCHER" />');
x = x.replace(/android:screenOrientation="[^"]*"/g, '');
// picture in picture: the player can shrink into a small window over other apps (the activity must allow it,
// and must not restart when its size changes)
if (!x.includes('supportsPictureInPicture')) x = x.replace(/(<activity\b[^>]*android:name="[^"]*MainActivity"[^>]*?)(\s*>)/, (m, a, b) => {
  a = a.replace(/android:configChanges="([^"]*)"/, (q, v) => 'android:configChanges="' + [...new Set(v.split('|').concat(['screenSize', 'smallestScreenSize', 'screenLayout', 'orientation']))].join('|') + '"');
  return a + '\n            android:supportsPictureInPicture="true"\n            android:resizeableActivity="true"' + b;
});
if (!x.includes('supportsPictureInPicture')) console.warn('AndroidManifest: picture-in-picture not added (MainActivity not found)');
// start on boot (optional, switched on in the app's settings)
if (!x.includes('WRITE_EXTERNAL_STORAGE')) x = x.replace('<application', '<uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />\n    <application');   // saving a download into Downloads on Android 9 and older
if (!x.includes('RECEIVE_BOOT_COMPLETED')) x = x.replace('<application', '<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" />\n    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />\n    <application');
if (!x.includes('BootStart$Receiver')) x = x.replace('</application>', `    <receiver android:name=".BootStart$Receiver" android:enabled="true" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
                <action android:name="com.htc.intent.action.QUICKBOOT_POWERON" />
            </intent-filter>
        </receiver>
    </application>`);
fs.writeFileSync(mf, x);
const draw = path.join(root, 'res', 'drawable'); fs.mkdirSync(draw, { recursive: true });
fs.copyFileSync(path.join(__dirname, '..', 'assets', 'banner.png'), path.join(draw, 'banner.png'));
const drawX = path.join(root, 'res', 'drawable-xhdpi'); fs.mkdirSync(drawX, { recursive: true });   // sharp TV banner on 1080p screens
fs.copyFileSync(path.join(__dirname, '..', 'assets', 'banner-xhdpi.png'), path.join(drawX, 'banner.png'));
console.log('Android manifest patched for TV + cleartext');

// Full screen: hide the status bar, navigation bar and the large-screen taskbar (projectors, tablets, TV boxes).
// A swipe from the screen edge shows them for a moment, then they hide again.
const javaRoot = path.join(root, 'java');
const findMain = dir => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) { const r = findMain(p); if (r) return r; } else if (f.name === 'MainActivity.java') return p; } return null; };
const mainJava = findMain(javaRoot);
if (mainJava) {
  const pkg = (fs.readFileSync(mainJava, 'utf8').match(/^package\s+([\w.]+);/m) || [])[1];
  fs.writeFileSync(path.join(path.dirname(mainJava), 'PairServer.java'), fs.readFileSync(path.join(__dirname, 'android', 'PairServer.java'), 'utf8').replace(/^package\s+[\w.]+;/m, `package ${pkg};`));
  fs.writeFileSync(path.join(path.dirname(mainJava), 'BootStart.java'), fs.readFileSync(path.join(__dirname, 'android', 'BootStart.java'), 'utf8').replace(/^package\s+[\w.]+;/m, `package ${pkg};`));
  fs.writeFileSync(path.join(path.dirname(mainJava), 'NativePlayer.java'), fs.readFileSync(path.join(__dirname, 'android', 'NativePlayer.java'), 'utf8').replace(/^package\s+[\w.]+;/m, `package ${pkg};`));
  fs.writeFileSync(path.join(path.dirname(mainJava), 'Downloader.java'), fs.readFileSync(path.join(__dirname, 'android', 'Downloader.java'), 'utf8').replace(/^package\s+[\w.]+;/m, `package ${pkg};`));
  fs.writeFileSync(path.join(path.dirname(mainJava), 'StreamProxy.java'), fs.readFileSync(path.join(__dirname, 'android', 'StreamProxy.java'), 'utf8').replace(/^package\s+[\w.]+;/m, `package ${pkg};`));
  fs.writeFileSync(mainJava, `package ${pkg};

import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private PairServer pair;
    private StreamProxy proxy;   // one connection per movie to the IPTV server (resume / seeking)
    private volatile int proxyPort;
    private String pairUrl;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativePlayer.class);   // Android's own video player (optional engine, see www/js/exo.js)
        registerPlugin(Downloader.class);   // movie / episode downloads (www/js/features.js)
        registerPlugin(BootStart.class);   // start the app when the device turns on (optional)
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) getBridge().getWebView().setBackgroundColor(0xFF0E0C0E);   // dark like the intro until the page paints
        goFullScreen();
        focusWebView();
        // "Add from your phone": small page on the home network, address shown on screen as a QR code
        new Thread(() -> {
            pair = new PairServer(json -> runOnUiThread(() -> {
                if (getBridge() != null && getBridge().getWebView() != null)
                    getBridge().getWebView().evaluateJavascript("window.DOOM_REMOTE_ADD&&window.DOOM_REMOTE_ADD(" + json + ")", null);
            }));
            pairUrl = pair.start();
            Handler h = new Handler(Looper.getMainLooper());
            for (int ms : new int[] { 200, 1000, 2500, 5000 }) h.postDelayed(this::markLan, ms);
        }).start();
        if (isTv()) { // tell the page it is on a TV so remote-control navigation is on from the start
            if (getBridge() != null && getBridge().getWebView() != null) { // let the page lay itself out on a wider virtual screen (see applyScale in ui.js)
                android.webkit.WebSettings ws = getBridge().getWebView().getSettings();
                ws.setUseWideViewPort(true); ws.setLoadWithOverviewMode(true);
            }
            Handler h = new Handler(Looper.getMainLooper());
            for (int ms : new int[] { 300, 1000, 2500, 5000 }) h.postDelayed(this::markTv, ms);
        }
    }

    private void markLan() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        if (proxy == null) {   // open the local port off the main thread, then come back here
            proxy = new StreamProxy();
            new Thread(() -> { proxyPort = proxy.start(); runOnUiThread(this::markLan); }).start();
        }
        if (proxyPort > 0) getBridge().getWebView().evaluateJavascript("window.DOOM_PROXY='http://127.0.0.1:" + proxyPort + "/v?u=';window.DOOM_LIVE='http://127.0.0.1:" + proxyPort + "/live?u=';", null);
        String ip = PairServer.lanIp();
        String url = (ip != null && pair != null && pair.port() > 0) ? ("http://" + ip + ":" + pair.port() + pair.path()) : null;
        getBridge().getWebView().evaluateJavascript("window.DOOM_LAN={url:" + (url == null ? "null" : "'" + url + "'") + "};window.dispatchEvent(new Event('doom-lan'));", null);
    }

    @Override
    public void onDestroy() {
        if (pair != null) pair.stop();
        if (proxy != null) proxy.stop();
        super.onDestroy();
    }

    private boolean isTv() {
        UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
        PackageManager pm = getPackageManager();
        return (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION)
            || pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
            || !pm.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
    }

    private void markTv() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        getBridge().getWebView().evaluateJavascript("window.__DOOM_TV=true;window.dispatchEvent(new Event('doom-tv'));", null);
    }

    private void focusWebView() {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView w = getBridge().getWebView();
        // requestFocus on a WebView that is not in touch mode (TV) moves the page focus to its FIRST element
        // ("initial focus"). This ran every time the window got focus back — e.g. while the TV keyboard
        // (its own focusable window) switched language — and pulled the focus out of the text box, so the
        // keyboard lost its connection. Turn that off and only ask for focus when the WebView does not have it.
        w.getSettings().setNeedInitialFocus(false);
        w.getSettings().setMediaPlaybackRequiresUserGesture(false);   // muted trailer previews start by themselves
        w.setFocusable(true);
        w.setFocusableInTouchMode(true);
        if (!w.hasFocus()) w.requestFocus();
    }

    @Override
    public void onResume() {
        super.onResume();
        goFullScreen();
        focusWebView();
        new Handler(Looper.getMainLooper()).postDelayed(this::markLan, 500);
    }

    // Holding OK on the remote repeats the key-down until the key is let go. Those repeats never reach the page:
    // the page sees one key-down (and the key-up), and is told once when the press has become a long press.
    // So a held OK can't click whatever opens under it (menus, the heart) again and again.
    private boolean okLong;
    private static boolean isOk(int k) { return k == KeyEvent.KEYCODE_DPAD_CENTER || k == KeyEvent.KEYCODE_ENTER || k == KeyEvent.KEYCODE_NUMPAD_ENTER || k == KeyEvent.KEYCODE_BUTTON_A; }
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        if (isOk(e.getKeyCode()) && e.getAction() == KeyEvent.ACTION_DOWN) {
            if (e.getRepeatCount() == 0) okLong = false;
            else {
                if (!okLong && e.getEventTime() - e.getDownTime() >= 500 && getBridge() != null && getBridge().getWebView() != null) {
                    okLong = true;
                    getBridge().getWebView().evaluateJavascript("window.DOOM_OK_LONG&&window.DOOM_OK_LONG()", null);
                }
                return true;
            }
        }
        return super.dispatchKeyEvent(e);
    }

    // ---- picture in picture: the video in a small window over other apps ----
    static volatile boolean pipAuto;           // a video is playing: pressing Home shrinks it instead of leaving
    static volatile int pipW = 16, pipH = 9;  // the video's shape
    private boolean wasPip;
    public boolean enterPip() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return false;
        try {
            int w = Math.max(1, pipW), h = Math.max(1, pipH);
            float r = (float) w / h;   // Android accepts shapes between 1:2.39 and 2.39:1
            if (r > 2.39f) { w = 239; h = 100; } else if (r < 1 / 2.39f) { w = 100; h = 239; }
            android.app.PictureInPictureParams p = new android.app.PictureInPictureParams.Builder().setAspectRatio(new android.util.Rational(w, h)).build();
            return enterPictureInPictureMode(p);
        } catch (Exception e) { return false; }
    }
    @Override
    public void onUserLeaveHint() { super.onUserLeaveHint(); if (pipAuto) enterPip(); }
    @Override
    public void onPictureInPictureModeChanged(boolean on, Configuration cfg) {
        super.onPictureInPictureModeChanged(on, cfg);
        wasPip = on;
        if (getBridge() != null && getBridge().getWebView() != null) getBridge().getWebView().evaluateJavascript("window.DOOM_PIP&&window.DOOM_PIP(" + on + ")", null);
    }
    @Override
    public void onStop() {
        // the small window was closed (its X): the video stops instead of playing on unseen
        if (wasPip && getBridge() != null && getBridge().getWebView() != null) getBridge().getWebView().evaluateJavascript("window.DOOM_PIP_CLOSED&&window.DOOM_PIP_CLOSED()", null);
        super.onStop();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) { goFullScreen(); focusWebView(); }
    }

    private void goFullScreen() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        c.hide(WindowInsetsCompat.Type.systemBars());
        c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }
}
`);
  console.log('MainActivity: full screen (system bars hidden)');
} else console.warn('MainActivity.java not found — full screen not applied');

// Version number from the build, and one fixed signing key so a new APK installs over the old one (keeps your data).
const gradle = path.join(__dirname, '..', 'android', 'app', 'build.gradle');
if (fs.existsSync(gradle)) {
  let g = fs.readFileSync(gradle, 'utf8');
  const n = parseInt(process.env.DOOM_BUILD || '1', 10) || 1;
  g = g.replace(/versionCode\s+\d+/, `versionCode ${n}`).replace(/versionName\s+"[^"]*"/, `versionName "1.0.${n}"`);
  const ks = path.join(__dirname, '..', 'android', 'app', 'doom-release.jks');
  if (process.env.DOOM_KEY_PASSWORD && fs.existsSync(ks) && !g.includes('signingConfigs.doom')) {
    g = g.replace(/android\s*\{/, `android {
    signingConfigs {
        doom {
            storeFile file("doom-release.jks")
            storePassword System.getenv("DOOM_KEY_PASSWORD")
            keyAlias "doom"
            keyPassword System.getenv("DOOM_KEY_PASSWORD")
        }
    }`);
    g = g.replace(/buildTypes\s*\{/, `buildTypes {
        debug {
            signingConfig signingConfigs.doom
        }`);
    g = g.replace(/(release\s*\{)/, `$1
            signingConfig signingConfigs.doom`);
    console.log('Signing with the fixed DOOM key');
  } else console.log('No signing key password: using a temporary debug key');
  fs.writeFileSync(gradle, g);
  console.log('Version', n);
}

// Android's own video player (Media3 / ExoPlayer) for the optional "native player" engine
if (fs.existsSync(gradle)) {
  let g = fs.readFileSync(gradle, 'utf8');
  if (!g.includes('androidx.media3')) {
  const M3 = '1.5.1';
  g = g.replace(/dependencies\s*\{/, m => m + `\n    implementation "androidx.media3:media3-exoplayer:${M3}"\n    implementation "androidx.media3:media3-exoplayer-hls:${M3}"\n    implementation "androidx.media3:media3-exoplayer-dash:${M3}"\n    implementation "androidx.media3:media3-ui:${M3}"`);
  g += '\nandroid {\n    lint {\n        checkReleaseBuilds false\n        abortOnError false\n    }\n}\n';
  fs.writeFileSync(gradle, g);
  console.log('build.gradle: Media3 (ExoPlayer) added');
  }
}

// Launch screen = the intro's dark background, nothing else. The default (Theme.SplashScreen) shows the app
// icon as a still picture before the page starts, so the intro looked like it began twice.
{
  const res = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
  const styles = path.join(res, 'values', 'styles.xml');
  if (fs.existsSync(styles)) {
    fs.mkdirSync(path.join(res, 'drawable'), { recursive: true });
    fs.writeFileSync(path.join(res, 'drawable', 'doom_blank.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle"><solid android:color="#00000000" /><size android:width="1dp" android:height="1dp" /></shape>\n');
    fs.writeFileSync(path.join(res, 'values', 'doom_colors.xml'), '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="doom_bg">#0E0C0E</color>\n</resources>\n');
    let st = fs.readFileSync(styles, 'utf8');
    st = st.replace(/<style name="AppTheme\.NoActionBarLaunch"[\s\S]*?<\/style>/, `<style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="windowSplashScreenBackground">@color/doom_bg</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/doom_blank</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
        <item name="android:windowBackground">@color/doom_bg</item>
        <item name="android:background">@color/doom_bg</item>
    </style>`);
    st = st.replace(/(<style name="AppTheme\.NoActionBar"[^>]*>)/, '$1\n        <item name="android:windowBackground">@color/doom_bg</item>');
    fs.writeFileSync(styles, st);
    console.log('launch screen: plain dark (no still icon before the intro)');
  }
}
