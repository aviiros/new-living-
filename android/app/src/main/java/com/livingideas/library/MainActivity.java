package com.livingideas.library;

import android.os.Build;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.view.ActionMode;
import android.webkit.JavascriptInterface;
import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.BridgeActivity;

import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.nl.translate.TranslateRemoteModel;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Set;

/**
 * 1) While a book is open the page shows its own highlight/note popup, so the system's text
 *    selection menu is hidden to avoid a double menu.
 * 2) Android's WebView has no working Web Speech API, so the books' "guided reading" would stay
 *    silent. This activity exposes the phone's own text-to-speech engine to the page as LiNative.*
 *    and the book shim (see platform-android.js) rebuilds speechSynthesis on top of it.
 */
public class MainActivity extends BridgeActivity {
  private volatile boolean blockMenu = false;
  private boolean rendererGuard = false;
  private WebView web;
  // ---- offline translation (Google ML Kit, models download once, then work without internet)
  private final HashMap<String, Translator> translators = new HashMap<>();
  private final java.util.concurrent.atomic.AtomicInteger inflight = new java.util.concurrent.atomic.AtomicInteger(0);
  private final HashMap<String, Integer> modelState = new HashMap<>(); // 1 = downloading, 2 = ready

  private void trEmit(String id, String kind, String text) {
    js("window.__liTr&&window.__liTr(" + q(id) + "," + q(kind) + "," + JSONObject.quote(text == null ? "" : text) + ")");
  }

  private WebView printView;
  private static abstract class Job implements Runnable { String id; int chars; long tQ, tS; boolean dead, started, muted; Job(String id) { this.id = id; } }
  // ---- on-device translation scheduler: a bounded number of requests are handed to ML Kit at a time (default 3, the same as the old page limit); the rest wait here, where they can be cancelled.
  // (Before, every request went to ML Kit at once and a cancelled page or book still kept the translator busy with work nobody wanted.)
  private final java.util.ArrayDeque<Job> tq = new java.util.ArrayDeque<>();
  private final HashMap<String, Job> byId = new HashMap<>();
  private int tActive = 0;
  private volatile int maxConc = 3;
  // measurements of this run of the app (read by the page: LiNative.trStats())
  private final Object stLock = new Object();
  private long stReq, stChars, stOut, stMlMs, stQueueMs, stFail, stCancel, stMaxMl, stFirstMl = -1, stInitMs, stInits, stPeakQ, stPeakPssKb, stPeakJavaKb;
  private void tEnqueue(Job j) {
    j.tQ = android.os.SystemClock.elapsedRealtime(); byId.put(j.id, j); tq.add(j);
    synchronized (stLock) { if (tq.size() > stPeakQ) stPeakQ = tq.size(); }
    tPump();
  }
  private void tPump() {
    while (tActive < maxConc && !tq.isEmpty()) {
      Job j = tq.poll(); if (j.dead) continue;
      tActive++; j.started = true; j.tS = android.os.SystemClock.elapsedRealtime();
      synchronized (stLock) { stQueueMs += j.tS - j.tQ; }
      try { j.run(); } catch (Exception e) { tDone(j, false, 0); trEmit(j.id, "err", why(e)); }
    }
  }
  private void tDone(Job j, boolean ok, int outLen) {
    long now = android.os.SystemClock.elapsedRealtime(), ml = now - j.tS; byId.remove(j.id); tActive--;
    synchronized (stLock) {
      stReq++; stChars += j.chars; stMlMs += ml; if (ml > stMaxMl) stMaxMl = ml; if (stFirstMl < 0) stFirstMl = ml; if (ok) stOut += outLen; else stFail++;
      if (stReq % 25 == 1) { try { long pss = android.os.Debug.getPss(); if (pss > stPeakPssKb) stPeakPssKb = pss; Runtime r = Runtime.getRuntime(); long jk = (r.totalMemory() - r.freeMemory()) / 1024; if (jk > stPeakJavaKb) stPeakJavaKb = jk; } catch (Exception ignored) {} }
    }
    tPump();
  }
  private String trStatsJson() {
    synchronized (stLock) {
      return "{\"reqs\":" + stReq + ",\"chars\":" + stChars + ",\"outChars\":" + stOut + ",\"mlMs\":" + stMlMs + ",\"queueMs\":" + stQueueMs + ",\"fail\":" + stFail + ",\"cancelled\":" + stCancel
        + ",\"maxMs\":" + stMaxMl + ",\"firstMs\":" + stFirstMl + ",\"initMs\":" + stInitMs + ",\"inits\":" + stInits + ",\"peakQueue\":" + stPeakQ + ",\"active\":" + tActive + ",\"queued\":" + tq.size()
        + ",\"conc\":" + maxConc + ",\"peakPssKb\":" + stPeakPssKb + ",\"peakJavaKb\":" + stPeakJavaKb + "}";
    }
  }
  private void trStatsReset() { synchronized (stLock) { stReq = stChars = stOut = stMlMs = stQueueMs = stFail = stCancel = stMaxMl = stInitMs = stInits = stPeakQ = stPeakPssKb = stPeakJavaKb = 0; stFirstMl = -1; } }
  private final HashMap<String, ArrayList<Job>> jobWaiters = new HashMap<>();

  private static String why(Exception e) {
    String m = e == null ? "" : e.getMessage();
    if (m == null || m.length() == 0) m = e == null ? "error" : e.getClass().getSimpleName();
    return m.length() > 90 ? m.substring(0, 90) : m;
  }

  private boolean saveToDownloads(java.io.File src, String name) throws Exception {
    java.io.InputStream in = new java.io.FileInputStream(src);
    try {
      if (android.os.Build.VERSION.SDK_INT >= 29) {
        android.content.ContentValues cv = new android.content.ContentValues();
        cv.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, name);
        cv.put(android.provider.MediaStore.Downloads.MIME_TYPE, "application/pdf");
        cv.put(android.provider.MediaStore.Downloads.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS + "/Living Ideas");
        android.net.Uri u = getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, cv);
        if (u == null) return false;
        java.io.OutputStream os = getContentResolver().openOutputStream(u);
        byte[] b = new byte[16384]; int n; while ((n = in.read(b)) > 0) os.write(b, 0, n); os.close();
        return true;
      }
      java.io.File dir = new java.io.File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS), "Living Ideas");
      if (!dir.exists() && !dir.mkdirs()) return false;
      java.io.OutputStream os = new java.io.FileOutputStream(new java.io.File(dir, name));
      byte[] b = new byte[16384]; int n; while ((n = in.read(b)) > 0) os.write(b, 0, n); os.close();
      return true;
    } finally { try { in.close(); } catch (Exception ignored) {} }
  }

  private boolean saveShot(android.graphics.Bitmap bm) {
    try {
      String name = "LivingIdeas-" + System.currentTimeMillis() + ".png";
      java.io.OutputStream os;
      if (android.os.Build.VERSION.SDK_INT >= 29) {
        android.content.ContentValues cv = new android.content.ContentValues();
        cv.put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, name);
        cv.put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png");
        cv.put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, android.os.Environment.DIRECTORY_PICTURES + "/Living Ideas");
        android.net.Uri u = getContentResolver().insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cv);
        if (u == null) return false;
        os = getContentResolver().openOutputStream(u);
      } else {
        java.io.File dir = new java.io.File(android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_PICTURES), "Living Ideas");
        if (!dir.exists() && !dir.mkdirs()) return false;
        os = new java.io.FileOutputStream(new java.io.File(dir, name));
      }
      bm.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, os); os.close();
      return true;
    } catch (Exception e) { return false; }
  }

  private void jsShot(final boolean ok) {
    runOnUiThread(new Runnable() { public void run() {
      try { getBridge().getWebView().evaluateJavascript("window.__liShot&&window.__liShot(" + ok + ")", null); } catch (Exception ignored) {}
    } });
  }

  private void jsSaved(final boolean ok, final String name) {
    runOnUiThread(new Runnable() { public void run() {
      try { getBridge().getWebView().evaluateJavascript("window.__liPdfSaved&&window.__liPdfSaved(" + ok + "," + org.json.JSONObject.quote(name) + ")", null); } catch (Exception ignored) {}
    } });
  }

  private boolean online() { try { return getSharedPreferences("li", Context.MODE_PRIVATE).getBoolean("online", false); } catch (Exception e) { return false; } }
  private final java.util.concurrent.ExecutorService net = java.util.concurrent.Executors.newFixedThreadPool(3);

  // Optional, chosen by the user (off by default): whole paragraphs go to the online translator.
  // If it fails the error is reported; the app never switches silently between online and on-device.
  private static String onlineTranslate(String text, String src, String tgt) throws Exception {
    java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL("https://translate.googleapis.com/translate_a/single?client=gtx&sl=" + src + "&tl=" + tgt + "&dt=t&ie=UTF-8&oe=UTF-8").openConnection();
    try {
      c.setConnectTimeout(8000); c.setReadTimeout(20000); c.setRequestMethod("POST"); c.setDoOutput(true);
      c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=UTF-8");
      c.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) LivingIdeas");
      byte[] body = ("q=" + java.net.URLEncoder.encode(text, "UTF-8")).getBytes("UTF-8");
      java.io.OutputStream os = c.getOutputStream(); os.write(body); os.close();
      if (c.getResponseCode() != 200) throw new Exception("http " + c.getResponseCode());
      java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(); java.io.InputStream in = c.getInputStream(); byte[] buf = new byte[8192]; int n;
      while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
      org.json.JSONArray root = new org.json.JSONArray(bo.toString("UTF-8")), segs = root.getJSONArray(0);
      StringBuilder sb = new StringBuilder();
      for (int i = 0; i < segs.length(); i++) { org.json.JSONArray sg = segs.optJSONArray(i); if (sg != null) sb.append(sg.optString(0, "")); }
      String r = sb.toString().trim();
      if (r.length() == 0) throw new Exception("empty");
      return r;
    } finally { c.disconnect(); }
  }

  // Diagnostics: every step goes to Logcat (tag LiTr) and, for the key steps, to the page (Translation language packs > Diagnostics).
  private void dbg(String m, boolean toPage) { android.util.Log.d("LiTr", m); if (toPage) trEmit("", "dbg", m); }

  private void doTranslate(final String id, final String text, final String src, final String tgt) {
    dbg("java recv id=" + id + " chars=" + text.length() + " " + src + ">" + tgt + " mode=" + (online() ? "online(user choice)" : "on-device ML Kit"), false);
    if (!online()) { doTranslateOffline(id, text, src, tgt); return; }
    net.execute(new Runnable() { public void run() {
      try { trEmit(id, "ok", onlineTranslate(text, src, tgt)); }
      catch (Exception e) { trEmit(id, "err", "online: " + why(e)); }   // no silent switch to the other mode: the user chose online
    } });
  }

  private void doTranslateOffline(final String id, final String text, final String src, final String tgt) {
    final String key = src + ">" + tgt;
    try {
      final String s = TranslateLanguage.fromLanguageTag(src), t = TranslateLanguage.fromLanguageTag(tgt);
      dbg("codes src=" + src + "->" + s + " tgt=" + tgt + "->" + t + " pack-state=" + modelState.get(key), true);
      if (s == null || t == null) { trEmit(id, "err", "language " + src + ">" + tgt); return; }
      Translator tr = translators.get(key);
      if (tr == null) {
        long t0 = android.os.SystemClock.elapsedRealtime();
        tr = Translation.getClient(new TranslatorOptions.Builder().setSourceLanguage(s).setTargetLanguage(t).build());
        translators.put(key, tr);
        synchronized (stLock) { stInits++; stInitMs += android.os.SystemClock.elapsedRealtime() - t0; }
      }
      final Translator trf = tr;
      final Job run = new Job(id) { public void run() {
        final Job self = this; inflight.incrementAndGet();
        trf.translate(text)
          .addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<String>() { public void onSuccess(String r) { inflight.decrementAndGet(); tDone(self, true, r.length()); if (!self.muted) trEmit(id, "ok", r); } })
          .addOnFailureListener(new com.google.android.gms.tasks.OnFailureListener() { public void onFailure(Exception e) { inflight.decrementAndGet(); tDone(self, false, 0); dbg("translate FAILED id=" + id + " " + why(e), true); if (!self.muted) trEmit(id, "err", why(e)); } });
      } };
      run.chars = text.length();
      Integer st = modelState.get(key);
      if (st != null && st == 2) { tEnqueue(run); return; }
      ArrayList<Job> w = jobWaiters.get(key);
      if (w == null) { w = new ArrayList<>(); jobWaiters.put(key, w); }
      w.add(run);
      if (st == null) {
        modelState.put(key, 1);
        dbg("pack download starting " + key, true);
        trEmit("", "prep", "");
        trf.downloadModelIfNeeded(new DownloadConditions.Builder().build())
          .addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<Void>() { public void onSuccess(Void v) {
            modelState.put(key, 2); dbg("pack ready " + key, true); trEmit("", "ready", "");
            ArrayList<Job> ws = jobWaiters.remove(key); if (ws != null) for (Job r : ws) if (!r.dead) tEnqueue(r);
          } })
          .addOnFailureListener(new com.google.android.gms.tasks.OnFailureListener() { public void onFailure(Exception e) {
            modelState.remove(key); translators.remove(key);
            String m = why(e);
            dbg("pack download FAILED " + key + ": " + m, true);
            trEmit("", "nomodel", m);
            ArrayList<Job> ws = jobWaiters.remove(key); if (ws != null) for (Job r : ws) trEmit(r.id, "err", m);
          } });
      }
    } catch (Exception e) { trEmit(id, "err", why(e)); }
  }

  private void js(final String code) {
    final WebView w = web;
    if (w == null) return;
    runOnUiThread(new Runnable() { public void run() { try { w.evaluateJavascript(code, null); } catch (Exception ignored) {} } });
  }

  private static String q(String s) { return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'"; }

  private boolean bridgeDone = false;

  // Capacitor 6 builds the Bridge and starts loading the page inside BridgeActivity.onCreate (before onStart), and
  // addJavascriptInterface only reaches pages loaded afterwards. So the interface is registered right after super.onCreate;
  // the page itself reloads once if it still finds no LiNative (see platform-android.js), and onStart is only a safety net.
  @Override
  public void onCreate(android.os.Bundle b) {
    super.onCreate(b);
    installBridge("onCreate");
  }

  @Override
  public void onStart() {
    super.onStart();
    installBridge("onStart");
    Speaker.I.attach(sinkRef);
  }

  private void installBridge(String from) {
    if (bridgeDone) return;
    if (getBridge() == null || getBridge().getWebView() == null) { android.util.Log.w("LiBridge", "no bridge/webview in " + from); return; }
    bridgeDone = true;
    android.util.Log.i("LiBridge", "registering LiNative from " + from);
    web = getBridge().getWebView();
    // Keep the layout stable: the system font scale must not blow text out of fixed boxes.
    try { web.getSettings().setTextZoom(100); } catch (Exception ignored) {}
    // The page's rendering process must keep a high priority while the app is in the background, otherwise Android removes it
    // after a few minutes and the app restarts when opened again.
    try { if (Build.VERSION.SDK_INT >= 26) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false); } catch (Exception ignored) {}
    try {
      if (Build.VERSION.SDK_INT >= 26 && !rendererGuard) {
        rendererGuard = true;
        getBridge().setWebViewClient(new com.getcapacitor.BridgeWebViewClient(getBridge()) {
          @Override public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail d) {
            final WebView w = v; runOnUiThread(new Runnable() { public void run() { try { w.reload(); } catch (Exception ignored) {} } });
            return true;
          }
        });
      }
    } catch (Exception ignored) {}
    web.addJavascriptInterface(new Object() {
      @JavascriptInterface public void blockMenu(boolean on) { blockMenu = on; }
      @JavascriptInterface public void init() { runOnUiThread(new Runnable() { public void run() { Speaker.I.init(getApplicationContext()); } }); }
      @JavascriptInterface public String voices() { return Speaker.I.voices(); }
      // one sentence (older pages)
      @JavascriptInterface public void speak(final String id, final String text, final String lang, final String voice, final double rate, final double pitch) {
        try {
          JSONArray a = new JSONArray(); JSONObject o = new JSONObject();
          o.put("id", id); o.put("t", text); o.put("l", lang); o.put("v", voice); o.put("r", rate); o.put("p", pitch);
          a.put(o); final String j = a.toString();
          runOnUiThread(new Runnable() { public void run() { Speaker.I.init(getApplicationContext()); Speaker.I.submit(j, false); } });
        } catch (Exception ignored) {}
      }
      // many sentences at once: [{id,t,l,v,r,p,g,b}]; flush=true replaces whatever is queued
      @JavascriptInterface public void speakBatch(final String json, final boolean flush) {
        runOnUiThread(new Runnable() { public void run() { Speaker.I.init(getApplicationContext()); Speaker.I.submit(json, flush); } });
      }
      // pause | resume | toggle | next | volup | voldown | stop
      @JavascriptInterface public void ttsCmd(final String c) {
        runOnUiThread(new Runnable() { public void run() {
          Speaker s = Speaker.I;
          if ("pause".equals(c)) s.pause(); else if ("resume".equals(c)) s.resume(); else if ("toggle".equals(c)) s.toggle();
          else if ("next".equals(c)) s.next(); else if ("volup".equals(c)) s.volume(true); else if ("voldown".equals(c)) s.volume(false);
          else if ("stop".equals(c)) s.stop(false);
        } });
      }
      @JavascriptInterface public void ttsMeta(final String title, final String sub) { runOnUiThread(new Runnable() { public void run() { Speaker.I.meta(title, sub); } }); }
      @JavascriptInterface public boolean ttsActive() { return Speaker.I.isActive(); }
      @JavascriptInterface public void translate(final String id, final String text, final String src, final String tgt) {
        runOnUiThread(new Runnable() { public void run() { doTranslate(id, text, src, tgt); } });
      }
      // Cancels requests that are still waiting (a page that was left, a book whose translation was stopped); one already inside ML Kit finishes silently.
      @JavascriptInterface public void cancelPending(final String idsJson) {
        runOnUiThread(new Runnable() { public void run() {
          try { String[] ids; if (idsJson.trim().startsWith("[")) { JSONArray a = new JSONArray(idsJson); ids = new String[a.length()]; for (int i = 0; i < ids.length; i++) ids[i] = a.getString(i); } else ids = idsJson.split(","); int n = 0; for (String idk : ids) { Job j = byId.get(idk.trim()); if (j == null) continue; if (!j.started) { j.dead = true; byId.remove(j.id); n++; } else j.muted = true; }
            if (n > 0) { synchronized (stLock) { stCancel += n; } } } catch (Exception ignored) {}
        } });
      }
      @JavascriptInterface public String trStats() { return trStatsJson(); }
      @JavascriptInterface public void trStatsReset() { runOnUiThread(new Runnable() { public void run() { MainActivity.this.trStatsReset(); } }); }
      @JavascriptInterface public void setConc(final int n) { maxConc = Math.max(1, Math.min(4, n)); runOnUiThread(new Runnable() { public void run() { tPump(); } }); }
      // Keeps the app alive (with a live progress notification) while a translation runs in the background.
      @JavascriptInterface public void sleepTimer(final int minutes) { runOnUiThread(new Runnable() { public void run() { Speaker.I.sleepTimer(minutes); } }); }
      @JavascriptInterface public int sleepLeft() { return Speaker.I.sleepLeft(); }
      @JavascriptInterface public void packs() {
        RemoteModelManager.getInstance().getDownloadedModels(TranslateRemoteModel.class)
          .addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<Set<TranslateRemoteModel>>() { public void onSuccess(Set<TranslateRemoteModel> set) {
            JSONArray a = new JSONArray(); for (TranslateRemoteModel m : set) a.put(m.getLanguage());
            js("window.__liPacks&&window.__liPacks(" + a.toString() + ")");
          } })
          .addOnFailureListener(new com.google.android.gms.tasks.OnFailureListener() { public void onFailure(Exception e) { js("window.__liPacks&&window.__liPacks(null)"); } });
      }
      @JavascriptInterface public void packGet(final String lang) {
        TranslateRemoteModel m = new TranslateRemoteModel.Builder(lang).build();
        RemoteModelManager.getInstance().download(m, new DownloadConditions.Builder().build())
          .addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<Void>() { public void onSuccess(Void v) { js("window.__liPackEv&&window.__liPackEv(" + JSONObject.quote(lang) + ",'ok','')"); } })
          .addOnFailureListener(new com.google.android.gms.tasks.OnFailureListener() { public void onFailure(Exception e) { js("window.__liPackEv&&window.__liPackEv(" + JSONObject.quote(lang) + ",'err'," + JSONObject.quote(why(e)) + ")"); } });
      }
      @JavascriptInterface public void packDel(final String lang) {
        runOnUiThread(new Runnable() { public void run() {
          if (inflight.get() > 0) { js("window.__liPackEv&&window.__liPackEv(" + JSONObject.quote(lang) + ",'err'," + JSONObject.quote("translation in progress, try again after it finishes") + ")"); return; }
          // close the translators that use this pack BEFORE deleting it, and clear their state
          java.util.Iterator<java.util.Map.Entry<String, Translator>> it = translators.entrySet().iterator();
          while (it.hasNext()) { java.util.Map.Entry<String, Translator> en = it.next(); String k = en.getKey(); if (k.startsWith(lang + ">") || k.endsWith(">" + lang)) { try { en.getValue().close(); } catch (Exception ignored) {} it.remove(); modelState.remove(k); jobWaiters.remove(k); } }
          dbg("pack delete " + lang + " (translators closed)", true);
          TranslateRemoteModel m = new TranslateRemoteModel.Builder(lang).build();
          RemoteModelManager.getInstance().deleteDownloadedModel(m)
            .addOnSuccessListener(new com.google.android.gms.tasks.OnSuccessListener<Void>() { public void onSuccess(Void v) { js("window.__liPackEv&&window.__liPackEv(" + JSONObject.quote(lang) + ",'del','')"); } })
            .addOnFailureListener(new com.google.android.gms.tasks.OnFailureListener() { public void onFailure(Exception e) { js("window.__liPackEv&&window.__liPackEv(" + JSONObject.quote(lang) + ",'err'," + JSONObject.quote(why(e)) + ")"); } });
        } });
      }
      @JavascriptInterface public void audioSession(final String title, final boolean playing, final int pos, final int dur) {
        runOnUiThread(new Runnable() { public void run() {
          try {
            AudioSessionService.title = title == null ? "" : title; AudioSessionService.playing = playing; AudioSessionService.pos = pos; AudioSessionService.dur = dur;
            AudioSessionService.cmd = new AudioSessionService.Cmd() { public void run(final String c, final double v) { runOnUiThread(new Runnable() { public void run() { js("window.__liAudioCmd&&window.__liAudioCmd(" + org.json.JSONObject.quote(c) + "," + v + ")"); } }); } };
            AudioSessionService svc = AudioSessionService.inst;
            if (svc != null) { svc.refresh(); return; }
            android.util.Log.i("LiAudio", "starting audiobook session service");
            android.content.Intent it = new android.content.Intent(MainActivity.this, AudioSessionService.class);
            if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(it); else startService(it);
          } catch (Exception e) { android.util.Log.e("LiAudio", "audioSession FAILED: " + e); }
        } });
      }
      @JavascriptInterface public void keepAlive(boolean on, String title, String text, int pct) {
        try {
          android.content.Intent it = new android.content.Intent(MainActivity.this, KeepAliveService.class);
          if (!on) { stopService(it); return; }
          it.putExtra("title", title); it.putExtra("text", text); it.putExtra("pct", pct);
          if (android.os.Build.VERSION.SDK_INT >= 26) startForegroundService(it); else startService(it);
        } catch (Exception ignored) {}
      }
      @JavascriptInterface public void screenshot() {
        runOnUiThread(new Runnable() { public void run() {
          try {
            final android.view.View v = getWindow().getDecorView();
            final android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(v.getWidth(), v.getHeight(), android.graphics.Bitmap.Config.ARGB_8888);
            if (android.os.Build.VERSION.SDK_INT >= 26) {
              android.view.PixelCopy.request(getWindow(), bm, new android.view.PixelCopy.OnPixelCopyFinishedListener() { public void onPixelCopyFinished(int r) { jsShot(r == android.view.PixelCopy.SUCCESS && saveShot(bm)); } }, new android.os.Handler(android.os.Looper.getMainLooper()));
            } else { v.draw(new android.graphics.Canvas(bm)); jsShot(saveShot(bm)); }
          } catch (Exception e) { jsShot(false); }
        } });
      }
      @JavascriptInterface public boolean kaStopped() { boolean v = KeepAliveService.stopRequested; KeepAliveService.stopRequested = false; return v; }
      @JavascriptInterface public boolean online() { return MainActivity.this.online(); }
      @JavascriptInterface public void setOnline(boolean v) { try { getSharedPreferences("li", Context.MODE_PRIVATE).edit().putBoolean("online", v).apply(); } catch (Exception ignored) {} }
      @JavascriptInterface public void printHtml(final String html, final String name) {
        runOnUiThread(new Runnable() { public void run() {
          try {
            final WebView w = new WebView(MainActivity.this);
            printView = w;
            final String job = (name == null || name.length() == 0) ? "Living Ideas" : name;
            w.setWebViewClient(new WebViewClient() {
              @Override public void onPageFinished(WebView v, String url) {
                final PrintAttributes pa = new PrintAttributes.Builder().setMediaSize(PrintAttributes.MediaSize.ISO_A4).setResolution(new PrintAttributes.Resolution("pdf", "pdf", 300, 300)).setMinMargins(new PrintAttributes.Margins(350, 350, 350, 350)).build();
                final String fname = job.replaceAll("[\\\\/:*?\"<>|]+", " ").trim() + ".pdf";
                try {
                  final java.io.File tmp = new java.io.File(getCacheDir(), "export-" + System.currentTimeMillis() + ".pdf");
                  new android.print.PdfPrint(pa).print(v.createPrintDocumentAdapter(job), tmp, new Runnable() { public void run() {
                    boolean saved = false;
                    try { saved = saveToDownloads(tmp, fname); } catch (Exception ignored) {}
                    try { tmp.delete(); } catch (Exception ignored) {}
                    if (!saved) { try { PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE); pm.print(job, printView.createPrintDocumentAdapter(job), pa); return; } catch (Exception ignored) {} }
                    jsSaved(saved, fname);
                    printView = null;
                  } }, new Runnable() { public void run() { jsSaved(false, fname); printView = null; } });
                } catch (Exception e) {
                  try { PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE); pm.print(job, v.createPrintDocumentAdapter(job), pa); } catch (Exception ignored) {}
                }
              }
            });
            w.loadDataWithBaseURL("https://localhost/", html, "text/html", "UTF-8", null);
          } catch (Exception ignored) {}
        } });
      }
      @JavascriptInterface public void stop() { runOnUiThread(new Runnable() { public void run() { Speaker.I.stop(true); } }); }
    }, "LiNative");
  }

  @Override
  public void onPause() {
    super.onPause();
    // Keep the page running and keep reading aloud when the screen turns off or another app is opened.
    try { getBridge().getWebView().resumeTimers(); getBridge().getWebView().onResume(); } catch (Exception ignored) {}
  }

  @Override
  public void onStop() {
    super.onStop();
    // Reading aloud goes on in the background: the page must keep running too (it only follows along with highlights).
    try { getBridge().getWebView().resumeTimers(); getBridge().getWebView().onResume(); } catch (Exception ignored) {}
  }

  private final Speaker.Sink sinkRef = new Speaker.Sink() {
    @Override public void events(String json) { js("window.__liTtsB&&window.__liTtsB(" + json + ")"); }
  };

  @Override
  public void onDestroy() {
    try { if (Speaker.I.sink == sinkRef) Speaker.I.attach(null); } catch (Exception ignored) {}
    for (Translator t : translators.values()) try { t.close(); } catch (Exception ignored) {}
    super.onDestroy();
  }

  @Override
  public void onActionModeStarted(ActionMode mode) {
    super.onActionModeStarted(mode);
    if (!blockMenu || mode == null) return;
    try { mode.getMenu().clear(); } catch (Exception ignored) {}
    if (Build.VERSION.SDK_INT >= 23) {
      try { mode.hide(Long.MAX_VALUE / 4); } catch (Exception ignored) {}
    }
  }
}
