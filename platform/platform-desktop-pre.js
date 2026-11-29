/* Windows (Electron) glue, part 1 — runs before platform-android.js.
   Makes the desktop shell look like the pieces the shared code already knows:
   LocalNotifications (daily quote / reading reminders) and LiNative (offline translation). */
(function () {
  var D = window.liDesk; if (!D) return;
  var granted = function () { return Promise.resolve({ display: 'granted' }); };
  var LN = {
    requestPermissions: granted, checkPermissions: granted,
    cancel: function (o) { D.cancel(((o && o.notifications) || []).map(function (n) { return n.id; })); return Promise.resolve(); },
    schedule: function (o) { D.schedule(JSON.parse(JSON.stringify((o && o.notifications) || []))); return Promise.resolve(); }
  };
  window.Capacitor = { isNativePlatform: function () { return true; }, Plugins: { LocalNotifications: LN } };
  window.LiNative = {
    init: function () {}, blockMenu: function () {}, stop: function () {}, voices: function () { return '[]'; },
    // the choices live in the program (main process), so they survive closing it and are the same in every book
    pref: function (k) { try { var p = D.prefs && D.prefs(); return !!(p && p[k]); } catch (e) { return false; } },
    setPref: function (k, v) { try { D.setPref(k, !!v); } catch (e) {} },
    // Two separate choices, kept apart: 'hq' = High Quality mode (local AI model Hy-MT3, Q4_K_M, the only High Quality model). 'acc' is an old setting that is no longer used.
    // Fast mode (hq off) uses the small local engines (Bergamot, then Marian).
    translate: function (id, text, src, tgt) { D.translate(id, text, src, tgt, this.online(), this.hq(), this.acc()); },
    slow: function () { return !this.online(); },
    hq: function () { return this.pref('hq'); },
    setHQ: function (v) { this.setPref('hq', v); },
    acc: function () { return this.pref('acc'); },
    setAcc: function (v) { this.setPref('acc', v); },
    online: function () { return this.pref('online'); },
    setOnline: function (v) { this.setPref('online', v); },
    // stop translations that nobody waits for any more (the person went back to the original / stopped); the engine drops them at once
    cancelPending: function (ids) { try { (ids || []).forEach(function (i) { D.cancelTranslate(i); }); } catch (e) {} },
    printHtml: function (html, name) { D.printPdf(html, name); }
  };

  // ---- messages of the translation engines in the person's own language (the engines send a code and details; the words live here)
  var NM = {
    ar: { ar: 'العربية', en: 'الإنجليزية', fr: 'الفرنسية', es: 'الإسبانية', it: 'الإيطالية', id: 'الإندونيسية' },
    en: { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', id: 'Indonesian' },
    fr: { ar: 'arabe', en: 'anglais', fr: 'français', es: 'espagnol', it: 'italien', id: 'indonésien' },
    es: { ar: 'árabe', en: 'inglés', fr: 'francés', es: 'español', it: 'italiano', id: 'indonesio' },
    it: { ar: 'arabo', en: 'inglese', fr: 'francese', es: 'spagnolo', it: 'italiano', id: 'indonesiano' },
    id: { ar: 'Arab', en: 'Inggris', fr: 'Prancis', es: 'Spanyol', it: 'Italia', id: 'Indonesia' }
  };
  var MSG = {
    nopair: { ar: '{s} ← {t}: غير متاحة دون إنترنت بعد. ثبّت حزمة اللغة (نحو {mb} ميجابايت) من الإعدادات ← الذكاء الاصطناعي.', en: '{s} → {t} is not available offline yet. Install the language pack (about {mb} MB) in Settings > Local AI.', fr: '{s} → {t} n’est pas encore disponible hors ligne. Installez le pack de langue (environ {mb} Mo) dans Réglages > IA locale.', es: '{s} → {t} aún no está disponible sin conexión. Instale el paquete de idioma (unos {mb} MB) en Ajustes > IA local.', it: '{s} → {t} non è ancora disponibile offline. Installa il pacchetto lingua (circa {mb} MB) in Impostazioni > IA locale.', id: '{s} → {t} belum tersedia tanpa internet. Pasang paket bahasa (sekitar {mb} MB) di Pengaturan > AI lokal.' },
    corrupt: { ar: 'ملف حزمة اللغة {s} ← {t} تالف أو ناقص. أعد تثبيتها من الإعدادات ← الذكاء الاصطناعي.', en: 'A language pack file for {s} → {t} is damaged or incomplete. Reinstall it in Settings > Local AI.', fr: 'Un fichier du pack {s} → {t} est endommagé ou incomplet. Réinstallez-le dans Réglages > IA locale.', es: 'Un archivo del paquete {s} → {t} está dañado o incompleto. Reinstálelo en Ajustes > IA local.', it: 'Un file del pacchetto {s} → {t} è danneggiato o incompleto. Reinstallalo in Impostazioni > IA locale.', id: 'Berkas paket {s} → {t} rusak atau tidak lengkap. Pasang ulang di Pengaturan > AI lokal.' },
    fastfail: { ar: 'تعذّرت الترجمة السريعة {s} ← {t}. أعد تثبيت حزمة اللغة من الإعدادات ← الذكاء الاصطناعي.', en: 'Fast translation {s} → {t} could not run. Reinstall the language pack in Settings > Local AI.', fr: 'La traduction rapide {s} → {t} n’a pas pu s’exécuter. Réinstallez le pack dans Réglages > IA locale.', es: 'No se pudo ejecutar la traducción rápida {s} → {t}. Reinstale el paquete en Ajustes > IA local.', it: 'La traduzione veloce {s} → {t} non è riuscita. Reinstalla il pacchetto in Impostazioni > IA locale.', id: 'Terjemahan cepat {s} → {t} gagal. Pasang ulang paket di Pengaturan > AI lokal.' },
    langunsup: { ar: 'الاتجاه {s} ← {t} غير مدعوم.', en: 'The direction {s} → {t} is not supported.', fr: 'La direction {s} → {t} n’est pas prise en charge.', es: 'La dirección {s} → {t} no es compatible.', it: 'La direzione {s} → {t} non è supportata.', id: 'Arah {s} → {t} tidak didukung.' },
    noreg: { ar: 'تعذّرت قراءة قائمة النماذج. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.', en: 'The model list could not be read. Check the internet connection and try again.', fr: 'La liste des modèles est illisible. Vérifiez la connexion Internet et réessayez.', es: 'No se pudo leer la lista de modelos. Compruebe la conexión a Internet e inténtelo de nuevo.', it: 'Impossibile leggere l’elenco dei modelli. Controlla la connessione a Internet e riprova.', id: 'Daftar model tidak dapat dibaca. Periksa koneksi internet dan coba lagi.' },
    hqfail: { ar: 'تعذّرت الترجمة عالية الجودة (Hy-MT3). لم يُستخدم أي نموذج أو محرك آخر. تأكد من تنزيل النموذج من الإعدادات ← الذكاء الاصطناعي، أو جرّب الترجمة السريعة.', en: 'High Quality translation (Hy-MT3) failed. No other model or engine was used. Make sure the model is installed in Settings > Local AI, or switch to Fast mode.', fr: 'La traduction haute qualité (Hy-MT3) a échoué. Aucun autre modèle ni moteur n’a été utilisé. Vérifiez que le modèle est installé dans Réglages > IA locale, ou passez au mode rapide.', es: 'Falló la traducción de alta calidad (Hy-MT3). No se usó ningún otro modelo ni motor. Compruebe que el modelo está instalado en Ajustes > IA local, o cambie al modo rápido.', it: 'La traduzione ad alta qualità (Hy-MT3) non è riuscita. Non è stato usato nessun altro modello o motore. Controlla che il modello sia installato in Impostazioni > IA locale, oppure passa alla modalità veloce.', id: 'Terjemahan berkualitas tinggi (Hy-MT3) gagal. Tidak ada model atau mesin lain yang dipakai. Pastikan model terpasang di Pengaturan > AI lokal, atau beralih ke mode cepat.' },
    installfail: { ar: 'فشل التثبيت. تأكد من الاتصال بالإنترنت وحاول مرة أخرى.', en: 'The installation failed. Check the internet connection and try again.', fr: 'L’installation a échoué. Vérifiez la connexion Internet et réessayez.', es: 'La instalación falló. Compruebe la conexión a Internet e inténtelo de nuevo.', it: 'Installazione non riuscita. Controlla la connessione a Internet e riprova.', id: 'Pemasangan gagal. Periksa koneksi internet dan coba lagi.' }
  };
  window.__liLoc = function (code, info) {
    var lg = 'ar'; try { lg = typeof LANG === 'string' && MSG.nopair[LANG] ? LANG : 'ar'; } catch (e) {}
    var m = MSG[code]; if (!m) return null; info = info || {};
    var n = NM[lg];
    return m[lg].replace('{s}', n[info.src] || info.src || '').replace('{t}', n[info.tgt] || info.tgt || '').replace('{mb}', String(info.mb || 35));
  };

  D.onTr(function (e) {
    if (e.kind === 'install' || e.kind === 'installed') { if (window.__liInstall) window.__liInstall(e); return; }
    var text = e.text; if (e.code) { var l = window.__liLoc(e.code, e.info); if (l) text = l; }
    if (window.__liTr) window.__liTr(e.id, e.kind, text);
  });
})();
