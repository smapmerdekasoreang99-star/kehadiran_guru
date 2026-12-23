// =========================================================
// Masuk petugas — Kehadiran Guru SMA Plus Merdeka Soreang
// (21 Des 2026, menggantikan gerbang PIN)
// Petugas masuk dengan akun (email + kata sandi, Supabase Auth). Perannya
// dibaca dari server (fungsi kg_peran, tabel kg_petugas):
//   lihat  : hanya melihat (23 Des 2026: semua kecuali Yuyun, Devy, Dewi, Asri, Fairina, Gunawan)
//   piket  : ketidakhadiran, penugasan pengganti, pelaksanaan piket
//   admin  : semuanya, ditambah verifikasi pengganti, hari libur, kehadiran staf
// Yang di sini hanya mengatur tombol; yang benar-benar menolak adalah
// aturan (RLS) di database.
//
// MASA PERALIHAN: PIN lama masih berlaku supaya pencatatan harian tidak
// terganggu. Setelah semua petugas lancar masuk dengan akun, ubah PIN_LAMA
// menjadi false BERSAMAAN dengan migrasi yang menutup hak tulis tanpa login.
// =========================================================
import { supabaseClient, perangkatPribadi, setPerangkatPribadi } from "./supabase-client.js?v=20261221a";

const PIN_LAMA = true;
const PIN_KODE = "merdeka2026";
const SESSION_KEY = "gp_unlocked";
const KUNCI_AKTIF = "kg_aktif_terakhir";
const BATAS_DIAM = 30 * 60 * 1000;      // komputer bersama: keluar sendiri setelah 30 menit tidak dipakai

let petugas = null;                      // { email, nama, peran }
let saatBerubah = null;

const pinTerbuka = () => PIN_LAMA && sessionStorage.getItem(SESSION_KEY) === "1";

// bagian: "catat" (piket dan admin) atau "kelola" (admin saja)
export function isUnlocked(bagian = "catat") {
    if (petugas) return petugas.peran === "admin" || (bagian === "catat" && petugas.peran === "piket");
    return pinTerbuka();
}

function gambarTombol() {
    const t = document.getElementById("lockToggle");
    if (!t) return;
    const terbuka = !!petugas || pinTerbuka();
    t.textContent = petugas ? (petugas.peran === "lihat" ? `👤 ${petugas.nama} · lihat saja` : `👤 ${petugas.nama}`) : terbuka ? "🔓 Edit aktif (PIN) — klik untuk kunci lagi" : "🔒 Masuk untuk mengisi";
    t.classList.toggle("unlocked", terbuka);
}
function kabari() { gambarTombol(); if (saatBerubah) saatBerubah(); }

// Peran dibaca dari server. Akun yang tidak terdaftar dikeluarkan lagi.
// Mengembalikan pesan galat, atau "" bila berhasil.
async function bacaPeran(sesi) {
    const { data, error } = await supabaseClient.rpc("kg_peran");
    if (error) return "Peran akun belum bisa diperiksa: " + error.message;
    if (!data?.peran) {
        await supabaseClient.auth.signOut({ scope: "local" });
        return "Akun ini belum terdaftar sebagai petugas Kehadiran Guru.";
    }
    petugas = { email: sesi.user.email, nama: data.nama || sesi.user.email, peran: data.peran };
    sessionStorage.removeItem(SESSION_KEY);
    catatAktif();
    return "";
}

async function keluar() {
    petugas = null;
    sessionStorage.removeItem(SESSION_KEY);
    kabari();
    await supabaseClient?.auth.signOut({ scope: "local" });
}

// ---------- Komputer bersama ----------
function catatAktif() { try { sessionStorage.setItem(KUNCI_AKTIF, String(Date.now())); } catch (e) { /* penyimpanan penuh */ } }
const terlaluLamaDiam = () => !perangkatPribadi() && Date.now() - Number(sessionStorage.getItem(KUNCI_AKTIF) || 0) > BATAS_DIAM;
// Waktu diam diperiksa SEBELUM sentuhan dicatat; tanpa itu komputer yang baru
// bangun dari tidur menganggap ketukan pertama orang lain sebagai pemakaian.
async function periksaDiam() {
    if (!petugas) return;
    if (terlaluLamaDiam()) { await keluar(); return; }
}
for (const ev of ["pointerdown", "keydown"]) {
    document.addEventListener(ev, (e) => {
        if (!petugas) return;
        if (terlaluLamaDiam()) { e.preventDefault(); e.stopPropagation(); keluar(); return; }
        catatAktif();
    }, { capture: true });
}
setInterval(periksaDiam, 30000);

// ---------- Pemasangan ----------
// onChange dipanggil setiap status masuk berubah, supaya halaman
// menggambar ulang tombol aksinya.
export function initLockUI(onChange) {
    saatBerubah = onChange;
    document.getElementById("lockToggle").addEventListener("click", () => {
        if (petugas) bukaDialogAkun(); else if (pinTerbuka()) keluar(); else bukaDialogMasuk();
    });
    gambarTombol();
    pulihkan();
}

async function pulihkan() {
    if (!supabaseClient) return;
    try {
        const { data } = await supabaseClient.auth.getSession();
        if (!data.session) return;
        if (terlaluLamaDiam()) { await keluar(); return; }
        const galat = await bacaPeran(data.session);
        if (galat) console.warn(galat);
        kabari();
    } catch (err) { console.error("Gagal memulihkan sesi masuk:", err); }
}
supabaseClient?.auth.onAuthStateChange((kejadian) => {
    if (kejadian === "SIGNED_OUT" && petugas) { petugas = null; kabari(); }
});

// ---------- Dialog masuk ----------
function bukaDialogMasuk() {
    const tirai = document.createElement("div");
    tirai.className = "modal-backdrop";
    tirai.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="masukJudul" style="max-width:380px;">
        <h2 id="masukJudul">Masuk petugas</h2>
        <form>
          <div class="field"><label for="masukEmail">Email</label>
            <input type="email" id="masukEmail" autocomplete="username" required /></div>
          <div class="field"><label for="masukSandi">Kata sandi</label>
            <input type="password" id="masukSandi" autocomplete="current-password" required /></div>
          <label class="masuk-pribadi"><input type="checkbox" id="masukPribadi" />
            <span>Ini perangkat pribadi saya, tetap masuk<small>Jangan dicentang di komputer bersama: di sana Anda keluar otomatis setelah 30 menit tidak dipakai.</small></span></label>
          <p class="masuk-galat" role="alert" hidden></p>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-batal>Batal</button>
            <button type="submit" class="btn btn-primary">Masuk</button>
          </div>
          ${PIN_LAMA ? '<p class="masuk-pin"><button type="button" data-pin>Belum punya akun? Pakai PIN lama</button></p>' : ""}
        </form>
      </div>`;
    document.body.appendChild(tirai);
    const cari = (q) => tirai.querySelector(q), galat = cari(".masuk-galat"), kirim = cari('[type="submit"]');
    const tutup = () => { document.removeEventListener("keydown", esc); tirai.remove(); };
    const esc = (e) => { if (e.key === "Escape") tutup(); };
    document.addEventListener("keydown", esc);
    cari("#masukPribadi").checked = perangkatPribadi();
    cari("#masukEmail").focus();
    cari("[data-batal]").addEventListener("click", tutup);
    cari("[data-pin]")?.addEventListener("click", () => {
        tutup();
        openPinModal(() => { sessionStorage.setItem(SESSION_KEY, "1"); kabari(); });
    });
    cari("form").addEventListener("submit", async (e) => {
        e.preventDefault();
        galat.hidden = true;
        const gagal = (pesan) => { galat.textContent = pesan; galat.hidden = false; };
        if (!supabaseClient) return gagal("Halaman ini berjalan dalam mode pratinjau.");
        kirim.disabled = true; kirim.textContent = "Memeriksa…";
        try {
            setPerangkatPribadi(cari("#masukPribadi").checked);
            const { data, error } = await supabaseClient.auth.signInWithPassword({
                email: cari("#masukEmail").value.trim(), password: cari("#masukSandi").value });
            if (error) return gagal(error.code === "invalid_credentials" || /invalid login/i.test(error.message)
                ? "Email atau kata sandi salah."
                : error.status === 429 ? "Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi."
                : "Belum bisa masuk. Periksa jaringan lalu coba lagi.");
            const pesan = await bacaPeran(data.session);
            if (pesan) return gagal(pesan);
            tutup(); kabari();
        } catch (err) {
            gagal("Belum bisa masuk. Periksa jaringan lalu coba lagi.");
        } finally { kirim.disabled = false; kirim.textContent = "Masuk"; }
    });
}

// ---------- Akun: ganti kata sandi / keluar (23 Des 2026) ----------
// Sandi lama diperiksa dulu (masuk ulang), supaya orang lain di komputer
// bersama yang menemukan sesi terbuka tidak bisa mengganti sandi.
const SANDI_MIN = 8;
function bukaDialogAkun() {
    const tirai = document.createElement("div");
    tirai.className = "modal-backdrop";
    const peranTeks = petugas.peran === "admin" ? "Admin" : petugas.peran === "piket" ? "Petugas piket" : "Melihat saja";
    tirai.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="akunJudul" style="max-width:380px;">
        <h2 id="akunJudul"></h2>
        <p class="akun-info"></p>
        <div data-pilihan class="modal-actions akun-pilihan">
          <button type="button" class="btn btn-ghost" data-batal>Tutup</button>
          <button type="button" class="btn btn-ghost" data-ganti>Ganti kata sandi</button>
          <button type="button" class="btn btn-primary" data-keluar>Keluar</button>
        </div>
        <form data-form hidden>
          <div class="field"><label for="sandiLama">Kata sandi sekarang</label>
            <input type="password" id="sandiLama" autocomplete="current-password" required /></div>
          <div class="field"><label for="sandiBaru">Kata sandi baru</label>
            <input type="password" id="sandiBaru" autocomplete="new-password" minlength="${SANDI_MIN}" required />
            <small class="akun-catatan">Paling sedikit ${SANDI_MIN} karakter. Jangan dibagikan ke orang lain.</small></div>
          <div class="field"><label for="sandiUlang">Ulangi kata sandi baru</label>
            <input type="password" id="sandiUlang" autocomplete="new-password" required /></div>
          <p class="masuk-galat" role="alert" hidden></p>
          <div class="modal-actions">
            <button type="button" class="btn btn-ghost" data-batal>Batal</button>
            <button type="submit" class="btn btn-primary">Simpan kata sandi</button>
          </div>
        </form>
        <p class="akun-berhasil" role="status" hidden>Kata sandi sudah diganti. Pakai kata sandi baru saat masuk berikutnya.</p>
      </div>`;
    document.body.appendChild(tirai);
    const cari = (q) => tirai.querySelector(q), galat = cari(".masuk-galat"), kirim = cari('[type="submit"]');
    cari("#akunJudul").textContent = petugas.nama;
    cari(".akun-info").textContent = `${peranTeks} · ${petugas.email}`;
    const tutup = () => { document.removeEventListener("keydown", esc); tirai.remove(); };
    const esc = (e) => { if (e.key === "Escape") tutup(); };
    document.addEventListener("keydown", esc);
    tirai.querySelectorAll("[data-batal]").forEach((b) => b.addEventListener("click", tutup));
    cari("[data-keluar]").addEventListener("click", () => { tutup(); keluar(); });
    cari("[data-ganti]").addEventListener("click", () => {
        cari("[data-pilihan]").hidden = true; cari("[data-form]").hidden = false; cari("#sandiLama").focus();
    });
    cari("[data-form]").addEventListener("submit", async (e) => {
        e.preventDefault();
        galat.hidden = true;
        const gagal = (pesan) => { galat.textContent = pesan; galat.hidden = false; };
        const lama = cari("#sandiLama").value, baru = cari("#sandiBaru").value;
        if (baru.length < SANDI_MIN) return gagal(`Kata sandi baru paling sedikit ${SANDI_MIN} karakter.`);
        if (baru !== cari("#sandiUlang").value) return gagal("Kata sandi baru dan ulangannya tidak sama.");
        if (baru === lama) return gagal("Kata sandi baru harus berbeda dari yang sekarang.");
        kirim.disabled = true; kirim.textContent = "Menyimpan…";
        try {
            const cek = await supabaseClient.auth.signInWithPassword({ email: petugas.email, password: lama });
            if (cek.error) return gagal(cek.error.status === 429
                ? "Terlalu banyak percobaan. Tunggu beberapa menit lalu coba lagi."
                : "Kata sandi sekarang salah.");
            const { error } = await supabaseClient.auth.updateUser({ password: baru });
            if (error) return gagal(error.code === "same_password" ? "Kata sandi baru harus berbeda dari yang sekarang."
                : error.code === "weak_password" ? "Kata sandi baru terlalu lemah. Pakai gabungan huruf dan angka yang lebih panjang."
                : "Kata sandi belum tersimpan. Periksa jaringan lalu coba lagi.");
            catatAktif();
            cari("[data-form]").hidden = true;
            cari(".akun-berhasil").hidden = false;
            setTimeout(tutup, 2500);
        } catch (err) {
            gagal("Kata sandi belum tersimpan. Periksa jaringan lalu coba lagi.");
        } finally { kirim.disabled = false; kirim.textContent = "Simpan kata sandi"; }
    });
}

// ---------- PIN lama (hanya masa peralihan) ----------
function openPinModal(onSuccess) {
    const modal = document.getElementById("pinModal");
    const input = document.getElementById("pinInput");
    const error = document.getElementById("pinError");
    const form = document.getElementById("pinForm");
    const cancelBtn = document.getElementById("pinCancel");

    input.value = "";
    error.hidden = true;
    modal.hidden = false;
    input.focus();

    function submit(e) {
        e.preventDefault();
        if (input.value === PIN_KODE) {
            cleanup();
            modal.hidden = true;
            onSuccess();
        } else {
            error.hidden = false;
        }
    }
    function cancel() { cleanup(); modal.hidden = true; }
    function cleanup() {
        form.removeEventListener("submit", submit);
        cancelBtn.removeEventListener("click", cancel);
    }
    form.addEventListener("submit", submit);
    cancelBtn.addEventListener("click", cancel);
}
