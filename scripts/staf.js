// =========================================================
// Kehadiran Staf — Guru Pengganti SMA Plus Merdeka Soreang
// =========================================================
// Mencatat HARI HADIR tenaga kependidikan yang honornya bergantung
// kedatangan: pola honor "bulanan + insentif kedatangan" (mis. satpam) dan
// "upah harian" (mis. tenaga harian kebersihan). Siapa berpola apa ditetapkan
// di Data Induk → Tugas Guru; ketentuan jam kerja dan hari libur kerja tiap
// orang di Data Induk → Jam Kerja Staf. Di sini hanya dicatat hadir atau
// tidak, dengan jam masuk dan pulang bila perlu.
//
// Staf berpola bulanan murni TIDAK ditampilkan: honornya tidak bergantung
// hari hadir, jadi mencatatnya di sini hanya menambah pekerjaan tanpa arti.
//
// Sumbu matriksnya: baris = orang, kolom = tanggal. Berbeda dengan
// Pelaksanaan Piket (baris tanggal), karena yang dibaca di sini adalah
// "siapa yang sudah berapa hari" — dan orangnya sedikit, tanggalnya banyak.
//
// Satu catatan = satu orang satu tanggal (kunci unik). Menyimpan ulang
// tanggal yang sudah ada berarti MENIMPA, sehingga unggahan rekaman
// fingerprint yang diulang tidak menggandakan apa pun.
//
// Rekaman mesin fingerprint diunggah lewat tombol "Unggah fingerprint":
// berkas ekspor mesin (satu baris per orang per tanggal) dibaca di browser,
// No. ID mesin dipetakan ke guru (peta disimpan di kg_fingerprint_pengguna),
// lalu tiap barisnya menjadi catatan bersumber "fingerprint". Yang terekam
// mesin bukan hanya staf berupah harian, jadi siapa pun yang punya catatan
// dalam rentang ikut tampil — dengan ketentuan jam kerja bawaan sekolah bila
// ia bukan pemegang tugas Staf.
// Rupiahnya dihitung Induk Pembiayaan lewat f_ip_kehadiran_staf.

import { supabaseClient, isSupabaseConfigured } from "../assets/supabase-client.js?v=20261221a";
import { isUnlocked, initLockUI } from "../assets/auth-gate.js?v=20261221a";
import { peringkatGuru } from "../assets/guru-order.js?v=20260921v";
import { muatRujukan } from "../assets/simpanan.js?v=20261004a";
import { ambilSemua, tombolSibuk, muatXLSX } from "../assets/aman.js?v=20261004a";

try { initLockUI(() => render()); } catch (err) { console.error("Gagal memasang tombol kunci:", err); }

function laporError(konteks, error) {
    console.error(konteks, error);
    let box = document.getElementById("errorBanner");
    if (!box) {
        box = document.createElement("div"); box.id = "errorBanner"; box.className = "error-banner";
        const main = document.querySelector("main"); main.insertBefore(box, main.firstChild);
    }
    const detail = error?.message || error?.details || String(error);
    box.innerHTML = `<strong>${esc(konteks)}</strong><br>${esc(detail)}<button type="button" class="error-close" aria-label="Tutup">×</button>`;
    box.querySelector(".error-close").addEventListener("click", () => box.remove());
}

const TABEL = "kg_kehadiran_staf";
const HARI_FROM_JS_DAY = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const HARI_PENDEK = { Senin: "Sen", Selasa: "Sel", Rabu: "Rab", Kamis: "Kam", Jumat: "Jum", Sabtu: "Sab" };
const BULAN_ID = ["Januari", "Februari", "Maret", "April", "Mei", "Juni",
                  "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const BULAN_PENDEK = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const POLA = { bulanan: "bulanan", bulanan_harian: "bulanan + insentif kedatangan", harian: "upah harian" };
/* Batas kolom yang digambar sekaligus — dua bulan cukup, dan rekap
   memakai rentang yang sama. */
const MAKS_HARI = 62;
/* Keterangan tidak hadir (keputusan 26 Oktober 2026). "Tidak Hadir" di
   database = Tanpa Keterangan, supaya catatan lama tetap sah. Ijin dan
   Sakit bernilai sebagian hadir: bobot × lama kerja menurut ketentuan.
   Bobot itu HANYA untuk persentase kehadiran (kinerja), tidak masuk Jam
   hadir dan tidak dibaca Induk Pembiayaan — pembiayaan tetap dari jam
   hadir sungguhan. */
/* HTTM (26 Oktober 2026): tidak ke sekolah karena penugasan. Dianggap hadir
   PENUH untuk persentase kehadiran (bobot 100 %), tetapi bukan hari hadir:
   tanpa konsumsi dan insentif kedatangan di Induk Pembiayaan. Tidak
   dihitung "tidak hadir". */
const LABEL_STATUS = { Hadir: "Hadir", "Tidak Hadir": "Tanpa Keterangan", Ijin: "Ijin", Sakit: "Sakit", HTTM: "HTTM (penugasan)" };
const PENDEK_STATUS = { "Tidak Hadir": "Tanpa ket.", Ijin: "Ijin", Sakit: "Sakit", HTTM: "HTTM" };
const KELAS_STATUS = { Hadir: "hadir", "Tidak Hadir": "absen", Ijin: "ijin", Sakit: "sakit", HTTM: "httm" };
const BOBOT = { Ijin: 0.10, Sakit: 0.20, HTTM: 1 };
const labelStatus = (s) => LABEL_STATUS[s] || s || "";
/* Satu scan saja dari mesin (aturan user 28 Oktober 2026): patokannya
   pertengahan jadwal kerja orang itu pada hari itu, dan hari itu dianggap
   hadir 50 %: jam yang hilang = scan ± setengah jam kerja hari itu
   (ralat user 28 Oktober 2026).
     scan <= pertengahan -> scan datang; pulang = scan + setengah jam kerja
     scan >  pertengahan -> scan pulang; masuk  = scan − setengah jam kerja
   Scan di luar jadwal dipatok dulu ke jadwal (datang sebelum jam masuk
   dihitung dari jam masuk; pulang sesudah jam pulang dihitung dari jam
   pulang), sehingga yang terhitung selalu tepat setengah hari. Jam scan
   aslinya tetap yang disimpan.
   Senin–Kamis 06.25–15.40: pertengahan 11.02.30, setengahnya 277,5 menit.
   Jumat 06.25–14.25: pertengahan 10.25, setengahnya 240 menit.
   Hari tanpa ketentuan (mis. libur kerja) memakai CADANGAN_SATU_SCAN.
   Kekurangan menit di sisi yang diasumsikan terhadap ketentuan dianggap
   tanpa keterangan (bernilai 0 %, ralat user 26 Oktober 2026). */
const CADANGAN_SATU_SCAN = { masuk: "06:25", pulang: "15:40" };
const TEKS_ASUMSI = "hari itu dianggap hadir 50 %: scan sampai pertengahan jadwal kerja dianggap datang dan pulangnya diasumsikan jam datang + setengah jam kerja; scan sesudahnya dianggap pulang dan masuknya diasumsikan jam pulang − setengah jam kerja (Senin–Kamis 277,5 menit, Jumat 240 menit; scan di luar jadwal dihitung dari jam jadwal)";

const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const jam5 = (t) => String(t || "").slice(0, 5);
const isoDari = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const todayISO = () => isoDari(new Date());
function tglIndo(iso) { const d = new Date(iso + "T00:00:00"); return `${d.getDate()} ${BULAN_ID[d.getMonth()]} ${d.getFullYear()}`; }
function tglPendek(iso) { const d = new Date(iso + "T00:00:00"); return `${d.getDate()} ${BULAN_PENDEK[d.getMonth()]}`; }

let state = {
    awal: "", akhir: "",
    tab: "matriks",
    guru: [],          // v_guru, untuk urutan masa kerja
    jamKerja: [],      // v_jam_kerja_guru: satu baris per staf per hari
    catatan: [],       // kg_kehadiran_staf dalam rentang
    libur: new Map(),  // tanggal -> keterangan (hari libur sekolah)
    hari: [],          // [{ iso, hari }] Senin–Sabtu dalam rentang
    jamBawaan: new Map(), // hari -> ketentuan bawaan sekolah (jam_kerja), bagi yang bukan Staf
    peta: new Map(),      // no_id mesin -> { nama_mesin, guru_id, abaikan }
    koreksi: new Map(),   // guru_id -> { jam_terjadwal_menit, jam_hadir_menit, hari_hadir } untuk rentang awal–akhir yang sedang tampil
};
const TABEL_KOREKSI = "kg_koreksi_jam_staf";
/* Kehadiran Kepala Sekolah (keputusan 25 September 2026): secara bawaan
   dianggap PENUH — tiap hari kerjanya dihitung hadir sepanjang ketentuan,
   apa pun rekaman fingerprint-nya. Mengubahnya menjadi "menurut fingerprint"
   seperti pimpinan lain (dan mengembalikannya) memerlukan PIN khusus.
   Pilihannya disimpan di kg_pengaturan_staf supaya Induk Pembiayaan
   (f_ip_kehadiran_staf, f_ip_honor_staf) membaca keadaan yang sama. */
const TABEL_PENGATURAN = "kg_pengaturan_staf";
const PIN_KEPSEK = "kepsek2026";

const cariCatatan = (tanggal, guruId) => state.catatan.find((c) => c.tanggal === tanggal && c.guru_id === guruId);

/* Staf yang hari hadirnya perlu dicatat, beserta ketentuan jam kerjanya
   per hari. Diturunkan dari v_jam_kerja_guru, yang sudah menggabungkan
   bawaan sekolah dan pengecualian per orang. */
function daftarStaf() {
    const per = new Map();
    for (const r of state.jamKerja) {
        if (!per.has(r.guru_id)) {
            const pola = r.pola_honor || "bulanan";
            per.set(r.guru_id, { guruId: r.guru_id, nama: r.nama, jabatan: r.jabatan || "Staf",
                                 pola, sumber: r.sumber_hadir || "fingerprint", jam: new Map(),
                                 // Kepala Sekolah: kehadirannya dianggap penuh kecuali diubah lewat PIN.
                                 kepsek: r.kelompok_tarif === "kepala_sekolah",
                                 // Hari hadirnya menentukan honor: hanya mereka yang
                                 // boleh diisi Hadir sekaligus lewat "Simpan yang belum tercatat".
                                 perluCatat: pola !== "bulanan" });
        }
        per.get(r.guru_id).jam.set(r.hari, { bekerja: !!r.bekerja, masuk: r.masuk, pulang: r.pulang, sumber: r.sumber });
    }
    // Yang punya catatan dalam rentang tetapi bukan pemegang tugas Staf — guru
    // biasa yang terekam mesin fingerprint. Ketentuan jamnya (untuk
    // membandingkan masuk/pulang) jam kerja bawaan sekolah. Hari kerjanya
    // hanya bagi yang DITANDAI di peta pengguna mesin (ukur_hari_kerja,
    // mis. guru BK yang kehadirannya tidak terukur dari kelas): hari kerja
    // mengikuti jam kerja bawaan supaya persentase kehadirannya dihitung.
    // Kehadirannya tidak menentukan honor, jadi tidak ikut "Simpan yang
    // belum tercatat" (perluCatat = false).
    const diukur = new Set([...state.peta.values()].filter((p) => p.ukur_hari_kerja && p.guru_id).map((p) => p.guru_id));
    for (const c of state.catatan) {
        if (per.has(c.guru_id)) continue;
        const g = state.guru.find((x) => x.id === c.guru_id);
        const ukur = diukur.has(c.guru_id);
        per.set(c.guru_id, { guruId: c.guru_id, nama: g?.nama || c.guru_id, jabatan: "Guru", pola: "",
                             sumber: "fingerprint", jam: ukur ? new Map(state.jamBawaan) : new Map(), perluCatat: false,
                             tanpaKetentuan: true, tanpaHariKerja: !ukur });
    }
    const urut = peringkatGuru(state.guru);
    const semua = [...per.values()].sort((a, b) => urut(a.guruId) - urut(b.guruId) || a.nama.localeCompare(b.nama, "id"));
    const punyaCatatan = new Set(state.catatan.map((c) => c.guru_id));
    return {
        // Kepala Sekolah selalu tampil, supaya mode kehadirannya terlihat.
        tampil: semua.filter((s) => s.perluCatat || punyaCatatan.has(s.guruId) || s.kepsek),
        bulanan: semua.filter((s) => !s.perluCatat && !punyaCatatan.has(s.guruId) && !s.kepsek).length,
    };
}

// Ketentuan jam pada satu hari: milik orang itu, atau bawaan sekolah bila
// ia tidak punya baris jam kerja (bukan Staf). Dipakai untuk membandingkan
// jam masuk/pulang — BUKAN untuk menentukan hari kerja (lihat bekerjaPada).
const ketentuanPada = (s, hari) => s.jam.get(hari) || state.jamBawaan.get(hari) || null;
const labelStaf = (s) => [s.jabatan, POLA[s.pola] || s.pola, s.sumber === "fingerprint" && "fingerprint",
                          s.kepsek && state.kepsekPenuh && "dianggap hadir 100 %"].filter(Boolean).join(" · ");
const menitDari = (t) => { const [h, m] = jam5(t).split(":").map(Number); return h * 60 + (m || 0); };

// Hari kerja orang itu pada tanggal itu: menurut ketentuannya, dan bukan hari libur sekolah.
const bekerjaPada = (s, d) => !!s.jam.get(d.hari)?.bekerja && !state.libur.has(d.iso);

// ---------- Boot ----------
async function boot() {
    document.getElementById("notice").hidden = isSupabaseConfigured;

    if (isSupabaseConfigured) {
        try {
            const r = await muatRujukan(supabaseClient, ["guru"], (baru) => { state.guru = baru.guru; render(); });
            state.guru = r.guru;
        } catch (err) { laporError("Gagal memuat daftar guru", err); return; }
        const [jb, pt, pg] = await Promise.all([
            supabaseClient.from("jam_kerja").select("hari, urutan, aktif, masuk, pulang"),
            supabaseClient.from("kg_fingerprint_pengguna").select("no_id, nama_mesin, guru_id, abaikan, ukur_hari_kerja"),
            supabaseClient.from(TABEL_PENGATURAN).select("kunci, nilai").eq("kunci", "kepsek_kehadiran"),
        ]);
        if (pg.error) laporError("Gagal memuat pengaturan kehadiran Kepala Sekolah (dianggap penuh)", pg.error);
        state.kepsekPenuh = (((pg.data || [])[0] || {}).nilai || "penuh") !== "fingerprint";
        if (jb.error) laporError("Gagal memuat jam kerja bawaan sekolah", jb.error);
        else state.jamBawaan = new Map((jb.data || []).map((r) => [r.hari, { bekerja: !!r.aktif, masuk: r.masuk, pulang: r.pulang, sumber: "bawaan" }]));
        if (pt.error) laporError("Gagal memuat peta pengguna mesin fingerprint (unggahan fingerprint tidak akan bisa disimpan)", pt.error);
        else state.peta = new Map((pt.data || []).map((r) => [String(r.no_id), r]));
    }

    const awal = document.getElementById("tglAwal");
    const akhir = document.getElementById("tglAkhir");
    for (const el of [awal, akhir]) {
        el.addEventListener("change", async () => { state.awal = awal.value; state.akhir = akhir.value; await muatRentang(); });
    }
    document.querySelectorAll(".rekap-tab").forEach((b) => b.addEventListener("click", () => {
        state.tab = b.dataset.tab;
        document.querySelectorAll(".rekap-tab").forEach((x) => x.classList.toggle("active", x === b));
        for (const t of ["matriks", "rekap"]) document.getElementById("tab-" + t).hidden = b.dataset.tab !== t;
        render();
    }));
    // Nonaktif sampai selesai (ketukan kedua di jaringan lambat tidak menyimpan/menghapus dua kali), lalu digambar ulang.
    document.getElementById("simpanSemua").addEventListener("click", (e) => tombolSibuk(e.currentTarget, simpanBelumTercatat).finally(render));
    document.getElementById("batalSemua").addEventListener("click", (e) => tombolSibuk(e.currentTarget, batalkanSemua).finally(render));

    pasangPekanPintas();
    pasangModal();
    pasangModalFinger();
    pasangPekan(seninDari(todayISO()));
}

// ---------- Rentang ----------
function seninDari(iso) {
    const d = new Date(iso + "T00:00:00");
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d;
}
// Sepekan Senin–Sabtu: Sabtu ikut karena jam kerja bawaan mengenalnya
// (dan sebagian staf memang bekerja Sabtu).
function pasangPekan(senin) {
    const sabtu = new Date(senin); sabtu.setDate(senin.getDate() + 5);
    state.awal = isoDari(senin); state.akhir = isoDari(sabtu);
    document.getElementById("tglAwal").value = state.awal;
    document.getElementById("tglAkhir").value = state.akhir;
    muatRentang();
}
function pasangPekanPintas() {
    const geser = (pekan) => { const s = seninDari(state.awal || todayISO()); s.setDate(s.getDate() + pekan * 7); pasangPekan(s); };
    document.getElementById("pekanIni").addEventListener("click", () => pasangPekan(seninDari(todayISO())));
    document.getElementById("pekanMundur").addEventListener("click", () => geser(-1));
    document.getElementById("pekanMaju").addEventListener("click", () => geser(1));
}

function hariRentang(awal, akhir) {
    const out = [];
    const d = new Date(awal + "T00:00:00"), batas = new Date(akhir + "T00:00:00");
    while (d <= batas && out.length < MAKS_HARI) {
        const hari = HARI_FROM_JS_DAY[d.getDay()];
        if (hari !== "Minggu") out.push({ iso: isoDari(d), hari });
        d.setDate(d.getDate() + 1);
    }
    return out;
}

/* Nomor muat: jawaban rentang lama dibuang bila rentang diganti lagi sebelum
   jawabannya tiba. catatanKunci menandai rentang milik state.catatan —
   simpan/batalkan sekaligus menunggu sampai catatan rentang di layar termuat,
   supaya tidak menghapus catatan rentang lama dengan konfirmasi rentang baru. */
let muatKe = 0;
const kunciRentang = () => state.awal + "|" + state.akhir;
function catatanSiap() {
    if (state.catatanKunci === kunciRentang()) return true;
    kabar("Catatan rentang ini masih dimuat — tunggu sebentar lalu coba lagi.");
    return false;
}

async function muatRentang() {
    const no = ++muatKe;
    state.catatanKunci = null;
    const card = document.getElementById("mainCard");
    const pesan = document.getElementById("pesanRentang");
    const liburBox = document.getElementById("liburNotice");
    const label = document.getElementById("rentangLabel");
    const tampilkanPesan = (teks) => { pesan.textContent = teks; pesan.hidden = false; liburBox.hidden = true; card.hidden = true; state.hari = []; label.textContent = "—"; };

    if (!state.awal || !state.akhir) return tampilkanPesan("Pilih tanggal mulai dan tanggal akhir.");
    if (state.akhir < state.awal) return tampilkanPesan("Tanggal akhir lebih awal daripada tanggal mulai. Tukar keduanya dahulu.");
    state.hari = hariRentang(state.awal, state.akhir);
    if (!state.hari.length) return tampilkanPesan("Tidak ada hari kerja dalam rentang ini.");
    if (state.hari.length >= MAKS_HARI) return tampilkanPesan(`Rentangnya terlalu panjang — paling banyak ${MAKS_HARI} hari sekaligus. Persempit, misalnya satu bulan.`);
    label.textContent = `${state.hari.length} hari`;
    pesan.hidden = true; card.hidden = false;

    if (isSupabaseConfigured) {
        const [jk, catatan, libur, koreksi] = await Promise.all([
            supabaseClient.from("v_jam_kerja_guru")
                .select("guru_id, nama, hari, urutan, sumber, bekerja, masuk, pulang, jabatan, pola_honor, sumber_hadir, kelompok_tarif"),
            // Berhalaman: sekitar dua puluh orang × dua bulan melewati batas 1.000 baris PostgREST.
            ambilSemua(() => supabaseClient.from(TABEL).select("id, tanggal, guru_id, status, masuk, pulang, sumber, catatan, jam_diasumsikan, ket_datang, ket_pulang, jeda_keluar, jeda_kembali, ket_jeda")
                .gte("tanggal", state.awal).lte("tanggal", state.akhir).order("id")),
            supabaseClient.from("kg_hari_libur").select("tanggal, keterangan")
                .gte("tanggal", state.awal).lte("tanggal", state.akhir),
            // Koreksi jam di tab Rekap berlaku untuk rentang yang persis sama.
            supabaseClient.from(TABEL_KOREKSI).select("guru_id, jam_terjadwal_menit, jam_hadir_menit, hari_hadir")
                .eq("awal", state.awal).eq("akhir", state.akhir),
        ]);
        if (no !== muatKe) return;
        if (jk.error) { laporError("Gagal memuat ketentuan jam kerja staf", jk.error); return; }
        if (catatan.error) { laporError("Gagal memuat catatan kehadiran staf", catatan.error); return; }
        if (koreksi.error) laporError("Gagal memuat koreksi jam rekap staf (angka rekap dipakai apa adanya)", koreksi.error);
        state.jamKerja = jk.data || [];
        state.catatan = catatan.data || [];
        state.libur = new Map((libur.data || []).map((l) => [l.tanggal, l.keterangan || ""]));
        state.koreksi = new Map((koreksi.data || []).map((k) => [k.guru_id, { jam_terjadwal_menit: k.jam_terjadwal_menit, jam_hadir_menit: k.jam_hadir_menit, hari_hadir: k.hari_hadir }]));
    } else {
        state.jamKerja = []; state.catatan = []; state.libur = new Map(); state.koreksi = new Map();
    }
    state.catatanKunci = kunciRentang();

    const liburDalamRentang = state.hari.filter((d) => state.libur.has(d.iso));
    liburBox.hidden = !liburDalamRentang.length;
    if (liburDalamRentang.length) {
        liburBox.innerHTML = `<b>${liburDalamRentang.length} hari libur sekolah dalam rentang ini:</b> `
            + liburDalamRentang.map((d) => esc(tglPendek(d.iso) + (state.libur.get(d.iso) ? ` (${state.libur.get(d.iso)})` : ""))).join(", ")
            + ". Hari itu tidak dihitung hari kerja dan tidak ikut terisi Hadir sendiri; bila ada yang tetap bertugas, catat satu per satu.";
    }
    render();
}

// ---------- Render ----------
/* Mode kehadiran Kepala Sekolah hanya diubah dari dialog Rincian di Rekap
   hari hadir, yang untuk Kepala Sekolah sudah dijaga PIN khusus. Tidak ada
   pemberitahuan di halaman; matriks hanya menyebutnya di label namanya. */
async function ubahModeKepsek(guruId) {
    const keFingerprint = state.kepsekPenuh;
    const nilai = keFingerprint ? "fingerprint" : "penuh";
    if (isSupabaseConfigured) {
        const { error } = await supabaseClient.from(TABEL_PENGATURAN)
            .upsert({ kunci: "kepsek_kehadiran", nilai, diubah_pada: new Date().toISOString() }, { onConflict: "kunci" });
        if (error) { laporError("Gagal menyimpan pengaturan kehadiran Kepala Sekolah", error); return; }
    }
    state.kepsekPenuh = nilai !== "fingerprint";
    kabar(state.kepsekPenuh ? "Kehadiran Kepala Sekolah kembali dianggap penuh (100 %)." : "Kehadiran Kepala Sekolah kini dihitung menurut fingerprint.");
    render();
    if (guruId) bukaRincian(guruId, true);   // rincian digambar ulang dengan mode baru, tanpa PIN lagi
}

function render() {
    if (!state.hari.length) return;
    if (state.tab === "rekap") renderRekap(); else renderMatriks();
    // Rincian yang sedang terbuka ikut dihitung ulang sesudah catatan berubah.
    if (rincianAktif && !document.getElementById("rincianModal").hidden) bukaRincian(rincianAktif.s.guruId);
}

function pitaHtml(d, s) {
    const c = cariCatatan(d.iso, s.guruId);
    const status = c ? (KELAS_STATUS[c.status] || "absen") : "draf";
    const k = ketentuanPada(s, d.hari);
    const ketentuan = k?.bekerja ? `${jam5(k.masuk)}–${jam5(k.pulang)}${s.tanpaKetentuan ? " (bawaan sekolah)" : ""}` : "libur kerja";
    // Jam yang diasumsikan (tidak terekam mesin) ditandai bintang.
    const bintang = (sisi) => c?.jam_diasumsikan === sisi ? "*" : "";
    const teks = !c ? "belum" : c.status !== "Hadir" ? (PENDEK_STATUS[c.status] || c.status)
        : (c.masuk ? `${jam5(c.masuk)}${bintang("masuk")}–${c.pulang ? jam5(c.pulang) + bintang("pulang") : "…"}` : "Hadir")
          + (c.ket_datang || c.ket_pulang || c.jeda_keluar ? "°" : "");
    // Terlambat dari jam masuk yang diasumsikan bukan terlambat sungguhan, melainkan ijin.
    const terlambat = c?.status === "Hadir" && c.jam_diasumsikan !== "masuk" && c.masuk && k?.masuk && jam5(c.masuk) > jam5(k.masuk);
    const judul = [s.nama, tglIndo(d.iso), `Ketentuan: ${ketentuan}`,
        c ? `Status: ${labelStatus(c.status)}${BOBOT[c.status] ? ` (bernilai ${BOBOT[c.status] * 100} % hadir)` : ""}${c.masuk ? ` (${jam5(c.masuk)}–${jam5(c.pulang) || "?"})` : ""} · ${c.sumber}` : "Belum dicatat",
        c?.ket_datang ? `Datang terlambat beralasan: ${labelStatus(c.ket_datang)}` : "",
        c?.ket_pulang ? `Pulang cepat beralasan: ${labelStatus(c.ket_pulang)}` : "",
        c?.jeda_keluar ? `Keluar ${jam5(c.jeda_keluar)}–${jam5(c.jeda_kembali)}${c.ket_jeda ? ` (${labelStatus(c.ket_jeda)})` : " (tanpa keterangan)"}` : "",
        c?.jam_diasumsikan ? `* Jam ${c.jam_diasumsikan} tidak terekam mesin: diasumsikan setengah jam kerja hari itu dari scan ${c.jam_diasumsikan === "pulang" ? "datang" : "pulang"} (hadir 50 %); kekurangannya dianggap tanpa keterangan (0 %)` : "",
        terlambat ? "Masuk lebih lambat dari ketentuan" : "",
        c?.catatan ? `Catatan: ${c.catatan}` : "",
        isUnlocked("kelola") ? "Ketuk untuk memilih kehadirannya" : "Masuk sebagai admin untuk mencatat"].filter(Boolean).join("\n");
    return `<div class="pk-pita lebar ${status}${terlambat ? " terlambat" : ""}" role="button" tabindex="0"
        data-tanggal="${esc(d.iso)}" data-guru="${esc(s.guruId)}" title="${esc(judul)}">${esc(teks)}${
        c?.catatan ? '<span class="pk-tanda" aria-hidden="true">•</span>' : ""}</div>`;
}

function renderMatriks() {
    const { tampil, bulanan } = daftarStaf();
    const hariNyata = todayISO();
    const html = [];
    html.push('<thead><tr><th class="m-sudut">Staf</th>');
    for (const d of state.hari) {
        const libur = state.libur.has(d.iso);
        html.push(`<th class="m-hari${d.iso === hariNyata ? " sekarang" : ""}${libur ? " pk-libur" : ""}" title="${esc(tglIndo(d.iso))}${libur ? " · libur" : ""}">
            <span class="m-jam-ke">${HARI_PENDEK[d.hari]}</span><span class="m-jam-waktu">${esc(tglPendek(d.iso))}</span></th>`);
    }
    html.push("</tr></thead><tbody>");
    for (const s of tampil) {
        const nHadir = state.hari.filter((d) => cariCatatan(d.iso, s.guruId)?.status === "Hadir").length;
        const nKerja = state.hari.filter((d) => bekerjaPada(s, d)).length;
        html.push(`<tr><th scope="row" class="m-label"><span title="${esc(s.nama)}">${esc(s.nama)}</span>
            <small>${esc(labelStaf(s))} · ${s.tanpaHariKerja ? `${nHadir} hadir` : `${nHadir}/${nKerja} hadir`}</small></th>`);
        for (const d of state.hari) {
            const kerja = bekerjaPada(s, d);
            const c = cariCatatan(d.iso, s.guruId);
            const kelas = ["m-sel", "pk-hari-sel", "pk-staf-sel", d.iso === hariNyata && "sekarang", !kerja && "pk-libur"].filter(Boolean).join(" ");
            // Hari libur kerja tetap bisa dicatat (mis. lembur Sabtu), tetapi
            // sel kosongnya tidak menggoda: cukup tulisan "libur".
            // Yang tanpa hari kerja (bukan Staf, tidak ditandai diukur) tidak
            // punya "hari libur kerja": sel tanpa rekaman dibiarkan kosong.
            html.push(`<td class="${kelas}">${kerja || c ? pitaHtml(d, s) : s.tanpaHariKerja ? "" : '<span class="pk-kosong-teks">libur</span>'}</td>`);
        }
        html.push("</tr>");
    }
    html.push("</tbody>");

    const table = document.getElementById("matriksStaf");
    table.innerHTML = html.join("");
    table.classList.toggle("bisa-ubah", isUnlocked("kelola"));
    table.style.minWidth = `${190 + state.hari.length * 92}px`;
    document.getElementById("kosongStaf").hidden = tampil.length > 0;
    document.querySelector("#tab-matriks .matriks-scroll").hidden = !tampil.length;

    const unlocked = isUnlocked("kelola");
    table.querySelectorAll(".pk-pita").forEach((el) => {
        if (!unlocked) { el.removeAttribute("tabindex"); el.removeAttribute("role"); return; }
        el.addEventListener("click", () => bukaPilihan(el));
        el.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); bukaPilihan(el); } });
    });
    // Sel libur yang belum tercatat pun bisa diketuk saat edit aktif.
    if (unlocked) table.querySelectorAll("td.pk-libur").forEach((td) => {
        if (td.querySelector(".pk-pita")) return;
        const i = [...td.parentElement.children].indexOf(td) - 1;
        const s = tampil[[...table.tBodies[0].rows].indexOf(td.parentElement)];
        const d = state.hari[i];
        if (!s || !d) return;
        td.style.cursor = "pointer";
        td.addEventListener("click", () => bukaPilihan({ dataset: { tanggal: d.iso, guru: s.guruId } }));
    });

    renderRingkas(tampil, bulanan);
}

/* Lama kerja menurut ketentuan satu hari, dalam menit; 0 bila ketentuannya
   tidak lengkap. */
const durasiKetentuan = (k) => k?.masuk && k?.pulang ? Math.max(0, menitDari(k.pulang) - menitDari(k.masuk)) : 0;

/* Kepala Sekolah dalam mode penuh: tiap hari kerja dihitung hadir sepanjang
   ketentuan, tanpa terlambat, tanpa pulang cepat, tanpa "belum dicatat".
   Rekaman fingerprint-nya tetap tersimpan dan tampil di matriks, hanya tidak
   dihitung. */
function hitungPenuh(s) {
    let menitTerjadwal = 0, n = 0;
    const rincian = [];
    for (const d of state.hari) {
        const k = ketentuanPada(s, d.hari);
        const hariKerja = bekerjaPada(s, d);
        const durasi = hariKerja ? durasiKetentuan(k) : 0;
        if (hariKerja) { n++; menitTerjadwal += durasi; }
        const c = cariCatatan(d.iso, s.guruId);
        rincian.push({ iso: d.iso, hari: d.hari, hariKerja, ketentuan: k?.masuk && k?.pulang ? `${jam5(k.masuk)}–${jam5(k.pulang)}` : "",
                       durasi, status: hariKerja ? "Hadir" : (c ? c.status : ""), masuk: c?.masuk ? jam5(c.masuk) : "", pulang: c?.pulang ? jam5(c.pulang) : "",
                       telat: 0, cepat: 0, dihitung: durasi, sumber: hariKerja ? "bawaan penuh" : (c?.sumber || ""), catatan: c?.catatan || "",
                       keterangan: state.libur.has(d.iso) ? `libur sekolah${state.libur.get(d.iso) ? ` (${state.libur.get(d.iso)})` : ""}`
                                 : hariKerja ? "dianggap hadir penuh (bawaan Kepala Sekolah)" : "libur kerja" });
    }
    return { hariKerja: n, hadir: n, tidak: 0, tk: 0, ijin: 0, sakit: 0, httm: 0, terlambat: 0, belum: 0, menitTerlambat: 0, pulangCepat: 0, menitPulangCepat: 0,
             menitTerjadwal, menitHadir: menitTerjadwal, menitBobot: 0, rincian };
}

function hitungStaf(s) {
    if (s.kepsek && state.kepsekPenuh) return hitungPenuh(s);
    const kerja = state.hari.filter((d) => bekerjaPada(s, d));
    let hadir = 0, tidak = 0, tk = 0, ijin = 0, sakit = 0, httm = 0, terlambat = 0, belum = 0, menitTerlambat = 0, pulangCepat = 0, menitPulangCepat = 0;
    // Jam terjadwal: menit ketentuan pada tiap hari kerjanya dalam rentang.
    // Jam hadir: menit ketentuan pada hari ia HADIR, dikurangi menit
    // terlambat dan pulang cepat. Hari tidak hadir atau belum dicatat tidak
    // menyumbang. Hadir di luar hari kerja (lembur, hari libur sekolah)
    // dihitung dari jam masuk–pulang yang tercatat, karena tidak ada
    // ketentuan yang bisa dipotong.
    let menitTerjadwal = 0, menitHadir = 0;
    // Bobot ijin/sakit (menit): hanya untuk % kehadiran, di luar Jam hadir.
    let menitBobot = 0;
    // Jejak hitung per tanggal, untuk rincian dan keterangan sel rekap:
    // supaya "tidak hadir 1 hari" bisa ditelusuri hari apa dan berapa jam.
    const rincian = [];
    for (const d of state.hari) {
        const k = ketentuanPada(s, d.hari);
        const hariKerja = bekerjaPada(s, d);
        const durasi = durasiKetentuan(k);
        if (hariKerja) menitTerjadwal += durasi;
        const c = cariCatatan(d.iso, s.guruId);
        const r = { iso: d.iso, hari: d.hari, hariKerja, ketentuan: k?.masuk && k?.pulang ? `${jam5(k.masuk)}–${jam5(k.pulang)}` : "",
                    durasi: hariKerja ? durasi : 0, status: c ? c.status : "", masuk: c?.masuk ? jam5(c.masuk) + (c.jam_diasumsikan === "masuk" ? "*" : "") : "",
                    pulang: c?.pulang ? jam5(c.pulang) + (c.jam_diasumsikan === "pulang" ? "*" : "") : "",
                    telat: 0, cepat: 0, ijin: 0, dihitung: 0, bobot: 0, sumber: c?.sumber || "", catatan: c?.catatan || "",
                    keterangan: state.libur.has(d.iso) ? `libur sekolah${state.libur.get(d.iso) ? ` (${state.libur.get(d.iso)})` : ""}` : !hariKerja && !s.tanpaHariKerja ? "libur kerja" : "" };
        rincian.push(r);
        if (!c) { if (hariKerja) { belum++; r.keterangan = "belum dicatat"; } continue; }
        if (c.status !== "Hadir") {
            if (c.status === "HTTM") httm++;
            else { tidak++; if (c.status === "Ijin") ijin++; else if (c.status === "Sakit") sakit++; else tk++; }
            // Ijin/Sakit/HTTM bernilai sebagian/penuh dari ketentuan hari kerja itu — hanya untuk % kehadiran.
            const bobot = BOBOT[c.status] || 0;
            if (bobot && hariKerja) {
                r.bobot = Math.round(durasi * bobot);
                menitBobot += r.bobot;
                r.keterangan = [r.keterangan, `${labelStatus(c.status)}: bobot ${bobot * 100} % × ${jamMenit(durasi)} = ${jamMenit(r.bobot)} untuk % kehadiran${c.status === "HTTM" ? "; tanpa konsumsi dan insentif" : ""}`].filter(Boolean).join(" · ");
            }
            continue;
        }
        hadir++;
        /* Menit yang kurang di sisi datang / pulang (26 Oktober 2026): bila
           diberi alasan (Ijin/Sakit/HTTM) atau jamnya diasumsikan dari satu
           scan, menit itu bukan terlambat/pulang cepat — alasannya diberi bobot
           untuk % kehadiran (tanpa alasan = 0). Tanpa alasan dan jam dari
           mesin: terlambat/pulang cepat seperti biasa. Jam hadir (dasar
           insentif) tetap jam sungguhan. */
        const alasan = [];
        const sisi = (menit, ket, diasumsikan, kata) => {
            if (!ket && !diasumsikan) return false;
            r.ijin += menit;
            const b = hariKerja ? Math.round(menit * (BOBOT[ket] || 0)) : 0;
            r.bobot += b;
            alasan.push(`${kata} ${menit} menit ${ket ? labelStatus(ket) : "tanpa keterangan (0 %)"}${b ? ` = ${jamMenit(b)} untuk % kehadiran` : ""}`);
            return true;
        };
        if (c.masuk && k?.masuk && jam5(c.masuk) > jam5(k.masuk)) {
            const m = menitDari(c.masuk) - menitDari(k.masuk);
            if (!sisi(m, c.ket_datang, c.jam_diasumsikan === "masuk", "datang")) { r.telat = m; terlambat++; menitTerlambat += m; }
        }
        if (c.pulang && k?.pulang && jam5(c.pulang) < jam5(k.pulang)) {
            const m = menitDari(k.pulang) - menitDari(c.pulang);
            if (!sisi(m, c.ket_pulang, c.jam_diasumsikan === "pulang", "pulang")) { r.cepat = m; pulangCepat++; menitPulangCepat += m; }
        }
        // Keluar di tengah hari: menit yang jatuh di jendela hitung tidak dihitung jam hadir.
        if (c.jeda_keluar && c.jeda_kembali && c.masuk && c.pulang) {
            const kerjaPenuh = hariKerja && k?.masuk && k?.pulang;
            const lo = Math.max(menitDari(c.masuk), kerjaPenuh ? menitDari(k.masuk) : 0);
            const hi = Math.min(menitDari(c.pulang), kerjaPenuh ? menitDari(k.pulang) : 24 * 60);
            r.jeda = Math.max(0, Math.min(hi, menitDari(c.jeda_kembali)) - Math.max(lo, menitDari(c.jeda_keluar)));
            const b = hariKerja ? Math.round(r.jeda * (BOBOT[c.ket_jeda] || 0)) : 0;
            r.bobot += b;
            alasan.push(`keluar ${jam5(c.jeda_keluar)}–${jam5(c.jeda_kembali)} (${r.jeda} menit) ${c.ket_jeda ? labelStatus(c.ket_jeda) : "tanpa keterangan (0 %)"}${b ? ` = ${jamMenit(b)} untuk % kehadiran` : ""}`);
        }
        menitBobot += r.bobot;
        if (c.jam_diasumsikan) alasan.unshift(`jam ${c.jam_diasumsikan} diasumsikan (scan ${c.jam_diasumsikan === "pulang" ? "datang + " : "pulang − "}setengah jam kerja)`);
        if (alasan.length) r.keterangan = [r.keterangan, alasan.join("; ")].filter(Boolean).join(" · ");
        if (hariKerja) r.dihitung = Math.max(0, durasi - r.telat - r.cepat - r.ijin - (r.jeda || 0));
        else if (c.masuk && c.pulang) { r.dihitung = Math.max(0, menitDari(c.pulang) - menitDari(c.masuk) - (r.jeda || 0)); r.keterangan = [r.keterangan, "hadir di luar hari kerja: jam masuk–pulang"].filter(Boolean).join(" · "); }
        menitHadir += r.dihitung;
    }
    return { hariKerja: kerja.length, hadir, tidak, tk, ijin, sakit, httm, terlambat, belum, menitTerlambat, pulangCepat, menitPulangCepat, menitTerjadwal, menitHadir, menitBobot, rincian };
}

/* Hari efektif dalam rentang menurut jam kerja bawaan sekolah, dikelompokkan
   menurut lama kerjanya — "17 Sen–Kam (9:15) + 5 Jum (8:00)" — supaya jam
   terjadwal penuh bisa dicocokkan sekali lihat. */
function ringkasHariEfektif() {
    const kelompok = new Map(); // durasi -> { hari: Set, n }
    const libur = [];
    let terjadwal = 0;
    for (const d of state.hari) {
        if (state.libur.has(d.iso)) { libur.push(d); continue; }
        const k = state.jamBawaan.get(d.hari);
        if (!k?.bekerja) continue;
        const durasi = durasiKetentuan(k);
        if (!kelompok.has(durasi)) kelompok.set(durasi, { hari: new Set(), n: 0 });
        kelompok.get(durasi).hari.add(d.hari); kelompok.get(durasi).n++;
        terjadwal += durasi;
    }
    const namaHari = (set) => {
        const urut = HARI_FROM_JS_DAY.filter((h) => set.has(h)).map((h) => HARI_PENDEK[h] || h);
        return urut.length > 2 ? `${urut[0]}–${urut[urut.length - 1]}` : urut.join("/");
    };
    const bagian = [...kelompok.entries()].sort((a, b) => b[1].n - a[1].n)
        .map(([durasi, g]) => `${g.n} ${namaHari(g.hari)} (${jamMenit(durasi)})`);
    const nKerja = [...kelompok.values()].reduce((a, g) => a + g.n, 0);
    if (!nKerja) return "";
    return `Hari efektif menurut jam kerja bawaan sekolah: ${nKerja} hari kerja = ${bagian.join(" + ")} = ${jamMenit(terjadwal)}`
        + (libur.length ? ` · ${libur.length} libur sekolah: ${libur.map((d) => `${HARI_PENDEK[d.hari]} ${tglPendek(d.iso)}`).join(", ")}` : "")
        + ". Staf dengan ketentuan sendiri (Jam Kerja Staf) mengikuti ketentuannya.";
}

/* Jam terjadwal, jam hadir, dan hari hadir yang dipakai rekap: koreksi tangan
   bila ada, selain itu hasil hitungan. Induk Pembiayaan membaca koreksi yang
   sama (hari hadir: kolom Hadir, konsumsi staf, komponen pendukung per hari). */
function jamEfektif(s, h) {
    const k = state.koreksi.get(s.guruId) || {};
    return {
        terjadwal: k.jam_terjadwal_menit ?? h.menitTerjadwal, terjadwalDikoreksi: k.jam_terjadwal_menit != null,
        hadir: k.jam_hadir_menit ?? h.menitHadir, hadirDikoreksi: k.jam_hadir_menit != null,
        hariHadir: k.hari_hadir ?? h.hadir, hariHadirDikoreksi: k.hari_hadir != null,
    };
}
const jamMenit = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
// "152:30", "152.30", atau "152" (jam bulat) -> menit; null bila tidak terbaca.
function menitDariTeks(teks) {
    const m = /^\s*(\d+)(?:[:.,](\d{1,2}))?\s*$/.exec(teks);
    if (!m) return null;
    const menit = Number(m[2] || 0);
    if (menit > 59) return null;
    return Number(m[1]) * 60 + menit;
}

function renderRingkas(tampil, bulanan) {
    const t = tampil.reduce((a, s) => { const h = hitungStaf(s); for (const k in h) a[k] += h[k]; return a; },
        { hariKerja: 0, hadir: 0, tidak: 0, tk: 0, ijin: 0, sakit: 0, httm: 0, terlambat: 0, belum: 0, menitTerlambat: 0, pulangCepat: 0 });
    document.getElementById("ringkasMatriks").textContent = tampil.length
        ? `${state.hari.length} hari · ${tampil.length} staf · ${t.hariKerja} hari kerja · ${t.hadir} hadir · ${t.tidak} tidak hadir${t.tidak ? ` (${[t.tk && `${t.tk} tanpa ket.`, t.ijin && `${t.ijin} ijin`, t.sakit && `${t.sakit} sakit`].filter(Boolean).join(", ")})` : ""}${t.httm ? ` · ${t.httm} HTTM` : ""} · ${t.belum} belum dicatat`
        : "";
    document.getElementById("footMatriks").textContent =
        (bulanan ? `${bulanan} staf berpola honor bulanan murni tidak ditampilkan karena belum punya catatan dalam rentang ini — honornya tidak bergantung hari hadir. ` : "")
        + "Jam masuk dan pulang tidak wajib; bila diisi, yang lebih lambat dari ketentuan ditandai. "
        + "Tidak hadir dicatat dengan keterangannya: Ijin bernilai 10 % hadir, Sakit 20 % hadir, Tanpa Keterangan tidak bernilai — hanya untuk persentase kehadiran, bukan pembiayaan. "
        + "HTTM = tidak ke sekolah karena penugasan: dihitung hadir penuh untuk persentase kehadiran, tetapi tanpa konsumsi dan insentif. "
        + "Hadir sebagian (tanda °): menit terlambat, pulang cepat, atau keluar di tengah hari bisa diberi alasan Ijin/Sakit/HTTM di dialog; menit beralasan tidak dihitung terlambat/pulang cepat dan diberi bobot untuk persentase kehadiran, sedangkan jam hadir (dasar insentif) tetap jam sungguhan. "
        + "Rekaman mesin fingerprint diunggah lewat tombol di atas dan menimpa tanggal yang sama; catatan manual dipertahankan kecuali diminta ditimpa. "
        + `Bila mesin hanya merekam satu scan, ${TEKS_ASUMSI} (ditandai *); kekurangannya dianggap tanpa keterangan (0 %). `
        + "Nilai rupiahnya dihitung di aplikasi Induk Pembiayaan.";

    const unlocked = isUnlocked("kelola");
    document.getElementById("unggahFinger").disabled = !unlocked;
    const tertunda = draf(tampil).length;
    const tombol = document.getElementById("simpanSemua");
    tombol.disabled = !unlocked || !tertunda;
    tombol.textContent = tertunda ? `Simpan ${tertunda} yang belum tercatat` : "Semua sudah tercatat";
    const batal = document.getElementById("batalSemua");
    batal.hidden = !state.catatan.length;
    batal.disabled = !unlocked;
    batal.textContent = `Batalkan ${state.catatan.length} catatan dalam rentang ini`;
}

function renderRekap() {
    const { tampil } = daftarStaf();
    const unlocked = isUnlocked("kelola");
    const num = (v) => `<td class="num">${v}</td>`;
    const persen = (a, b) => b ? `<span class="persen ${a / b >= 0.95 ? "baik" : a / b >= 0.85 ? "sedang" : "rendah"}">${(a / b * 100).toFixed(2).replace(".", ",")}%</span>` : "—";
    // Sel jam: saat kunci edit terbuka berupa isian; nilai yang dikoreksi
    // tangan ditandai dan tetap menyebut angka hitungannya.
    const LABEL_KOREKSI = { terjadwal: "Jam terjadwal", hadir: "Jam hadir", harihadir: "Hadir" };
    const selJam = (s, kolom, nilai, dikoreksi, hitungan) => {
        const hari = kolom === "harihadir";   // hari hadir: angka bulat, bukan jam:menit
        const teks = (v) => hari ? String(v) : jamMenit(v);
        const judul = dikoreksi ? `Dikoreksi tangan · hitungan: ${teks(hitungan)}${hari ? " hari" : ""}` : "";
        const kelas = `num jam${dikoreksi ? " dikoreksi" : ""}`;
        if (!unlocked) return `<td class="${kelas}" title="${esc(judul)}">${teks(nilai)}</td>`;
        return `<td class="${kelas}"><input type="text" class="jam-koreksi${hari ? " hari-koreksi" : ""}" inputmode="numeric" value="${teks(nilai)}"
            data-guru="${esc(s.guruId)}" data-kolom="${kolom}" data-hitungan="${hitungan}"
            aria-label="${LABEL_KOREKSI[kolom]} ${esc(s.nama)}"
            title="${esc(judul || (hari ? "Ubah untuk mengoreksi jumlah hari hadir; kosongkan untuk kembali ke hitungan" : "Ubah untuk mengoreksi (jam:menit); kosongkan untuk kembali ke hitungan"))}"></td>`;
    };
    const baris = tampil.map((s) => { const h = hitungStaf(s); return { s, h, j: jamEfektif(s, h) }; });
    // Keterangan sel: tanggal, hari, dan jam di balik angkanya — supaya
    // "tidak hadir 1" langsung terbaca hari apa dan berapa jam yang hilang.
    const hariTeks = (r) => `${HARI_PENDEK[r.hari]} ${tglPendek(r.iso)}`;
    const selKet = (v, daftar) => `<td class="num${daftar.length ? " ada-ket" : ""}" title="${esc(daftar.join("\n"))}">${v}</td>`;
    const ketTidak = (h, status) => h.rincian.filter((r) => r.status === status).map((r) => `${hariTeks(r)}${r.durasi ? ` (${jamMenit(r.durasi)})` : ""}${r.catatan ? ` · ${r.catatan}` : ""}`);
    const ketTelat = (h) => h.rincian.filter((r) => r.telat).map((r) => `${hariTeks(r)}: masuk ${r.masuk}, +${r.telat} menit`);
    const ketBobot = (h) => h.rincian.filter((r) => r.bobot).map((r) => `${hariTeks(r)}: ${r.status === "Hadir" ? "menit beralasan" : labelStatus(r.status)} +${jamMenit(r.bobot)}`);
    const ketCepat = (h) => h.rincian.filter((r) => r.cepat).map((r) => `${hariTeks(r)}: pulang ${r.pulang}, −${r.cepat} menit`);
    const ketKerja = (h) => {
        const per = new Map();
        for (const r of h.rincian) if (r.hariKerja) { const g = per.get(r.durasi) || { hari: new Set(), n: 0 }; g.hari.add(HARI_PENDEK[r.hari]); g.n++; per.set(r.durasi, g); }
        return [...per.entries()].map(([durasi, g]) => `${g.n} hari ${[...g.hari].join("/")} × ${jamMenit(durasi)} = ${jamMenit(durasi * g.n)}`);
    };
    document.getElementById("bodyRekap").innerHTML = baris.map(({ s, h, j }, i) => `<tr>
        <td class="num">${i + 1}</td><td class="nama">${esc(s.nama)}</td><td>${esc(s.jabatan)}</td>
        <td>${esc(POLA[s.pola] || s.pola || "—")}${s.sumber === "fingerprint" ? ' <small style="color:var(--tinta-3)">fingerprint</small>' : ""}</td>
        ${selKet(h.hariKerja, ketKerja(h))}${selJam(s, "harihadir", j.hariHadir, j.hariHadirDikoreksi, h.hadir)}${selKet(h.tk, ketTidak(h, "Tidak Hadir"))}${selKet(h.ijin, ketTidak(h, "Ijin"))}${selKet(h.sakit, ketTidak(h, "Sakit"))}${selKet(h.httm, ketTidak(h, "HTTM"))}${selKet(h.menitTerlambat, ketTelat(h))}${selKet(h.menitPulangCepat, ketCepat(h))}
        ${selJam(s, "terjadwal", j.terjadwal, j.terjadwalDikoreksi, h.menitTerjadwal)}${selJam(s, "hadir", j.hadir, j.hadirDikoreksi, h.menitHadir)}
        <td class="num" title="${esc(ketBobot(h).join("\n"))}">${h.menitBobot ? jamMenit(h.menitBobot) : ""}</td>
        <td class="num">${persen(j.hadir + h.menitBobot, j.terjadwal)}</td>
        <td><button type="button" class="btn btn-ghost btn-kecil" data-rincian="${esc(s.guruId)}" title="Jejak hitung per tanggal ${esc(s.nama)}">Rincian</button></td></tr>`).join("")
        || `<tr><td colspan="17" class="empty-state">Belum ada staf yang hari hadirnya perlu dicatat.</td></tr>`;
    document.getElementById("hariEfektif").textContent = ringkasHariEfektif();
    const t = baris.reduce((a, { h, j }) => {
        for (const k in h) a[k] += h[k];
        a.terjadwal += j.terjadwal; a.jamHadir += j.hadir; a.bobot += h.menitBobot; a.hariHadir += j.hariHadir; return a;
    }, { hariHadir: 0, hariKerja: 0, hadir: 0, tidak: 0, tk: 0, ijin: 0, sakit: 0, httm: 0, terlambat: 0, belum: 0, menitTerlambat: 0, pulangCepat: 0, menitPulangCepat: 0, menitTerjadwal: 0, menitHadir: 0, menitBobot: 0, terjadwal: 0, jamHadir: 0, bobot: 0 });
    document.getElementById("footRekap").innerHTML = baris.length ? `<tr class="total"><td></td><td colspan="3">Total (${baris.length} orang)</td>
        ${num(t.hariKerja)}${num(t.hariHadir)}${num(t.tk)}${num(t.ijin)}${num(t.sakit)}${num(t.httm)}${num(t.menitTerlambat)}${num(t.menitPulangCepat)}${num(jamMenit(t.terjadwal))}${num(jamMenit(t.jamHadir))}${num(t.bobot ? jamMenit(t.bobot) : "")}<td class="num">${persen(t.jamHadir + t.bobot, t.terjadwal)}</td><td></td></tr>` : "";
    const nKoreksi = baris.filter(({ j }) => j.terjadwalDikoreksi || j.hadirDikoreksi || j.hariHadirDikoreksi).length;
    document.getElementById("ringkasRekap").textContent = `${tglIndo(state.awal)} – ${tglIndo(state.akhir)} · ${state.catatan.length} catatan${nKoreksi ? ` · ${nKoreksi} dikoreksi tangan` : ""}`;

    const table = document.getElementById("tabelRekap");
    table.classList.toggle("bisa-ubah", unlocked);
    table.querySelectorAll(".jam-koreksi").forEach((input) => {
        input.addEventListener("change", () => simpanKoreksi(input));
        input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); input.blur(); } });
    });
    table.querySelectorAll("[data-rincian]").forEach((b) => b.addEventListener("click", () => bukaRincian(b.dataset.rincian)));
}

// ---------- Rincian per orang ----------
/* Jejak hitung Jam terjadwal dan Jam hadir satu orang, tanggal demi tanggal,
   dengan jumlahnya — supaya tiap menit di rekap bisa diverifikasi dan
   koreksi tangan punya dasar. Bisa diunduh sebagai xlsx. */
let rincianAktif = null;

function bukaRincian(guruId, sudahPin) {
    const s = daftarStaf().tampil.find((x) => x.guruId === guruId);
    if (!s) return;
    // Rincian Kepala Sekolah dijaga PIN khusus: di sinilah mode kehadirannya diubah.
    if (s.kepsek && !sudahPin) {
        const pin = window.prompt("Masukkan PIN khusus untuk membuka rincian kehadiran Kepala Sekolah:");
        if (pin == null) return;
        if (pin !== PIN_KEPSEK) { kabar("PIN salah. Rincian Kepala Sekolah tidak dibuka."); return; }
    }
    const h = hitungStaf(s);
    const j = jamEfektif(s, h);
    const unlocked = isUnlocked("kelola");
    rincianAktif = { s, h, j };
    document.getElementById("rincianNama").textContent = s.nama;
    document.getElementById("rincianSub").textContent = `${labelStaf(s)} · ${tglIndo(state.awal)} – ${tglIndo(state.akhir)}`;
    const menit = (v) => v ? String(v) : "";
    document.querySelector("#rincianTabel tbody").innerHTML = h.rincian.map((r) => {
        const kelas = [r.status && r.status !== "Hadir" && "r-tidak", !r.hariKerja && "r-libur", r.hariKerja && !r.status && "r-belum"].filter(Boolean).join(" ");
        return `<tr class="${kelas}"><td>${esc(tglPendek(r.iso))}</td><td>${esc(HARI_PENDEK[r.hari])}</td>
            <td>${esc(r.ketentuan)}</td><td class="num">${r.hariKerja ? jamMenit(r.durasi) : ""}</td>
            <td>${esc(labelStatus(r.status) || (r.hariKerja ? "belum dicatat" : ""))}</td>
            <td class="num">${esc(r.masuk)}</td><td class="num">${esc(r.pulang)}</td>
            <td class="num">${menit(r.telat)}</td><td class="num">${menit(r.cepat)}</td>
            <td class="num">${r.status === "Hadir" ? jamMenit(r.dihitung) : ""}</td>
            <td class="ket">${esc([r.keterangan, r.catatan, r.sumber === "fingerprint" && r.status ? "fingerprint" : ""].filter(Boolean).join(" · "))}</td>
            <td>${unlocked ? `<button type="button" class="btn btn-ghost btn-kecil" data-ubah="${esc(r.iso)}" title="Ubah catatan ${esc(HARI_PENDEK[r.hari])} ${esc(tglPendek(r.iso))}">Ubah</button>` : ""}</td></tr>`;
    }).join("");
    // Perbaikan detail langsung dari rincian: dialog kehadiran satu tanggal
    // yang sama dengan di matriks; sesudah tersimpan, rincian digambar ulang.
    document.querySelectorAll("#rincianTabel [data-ubah]").forEach((b) =>
        b.addEventListener("click", () => bukaPilihan({ dataset: { tanggal: b.dataset.ubah, guru: s.guruId } })));
    document.getElementById("rincianPetunjuk").textContent = unlocked
        ? "Ketuk Ubah pada baris yang perlu diperbaiki — misalnya tercatat tidak hadir tetapi setelah dikonfirmasi ternyata hadir. Perubahannya tersimpan sebagai catatan manual dan rincian ini langsung dihitung ulang."
        : "Masuk sebagai admin untuk memperbaiki catatan tiap tanggal dari sini.";
    document.querySelector("#rincianTabel tfoot").innerHTML = `<tr class="total">
        <td colspan="3">Jumlah · ${h.hariKerja} hari kerja · ${h.hadir} hadir · ${h.tidak} tidak hadir${h.tidak ? ` (${[h.tk && `${h.tk} tanpa ket.`, h.ijin && `${h.ijin} ijin`, h.sakit && `${h.sakit} sakit`].filter(Boolean).join(", ")})` : ""}${h.httm ? ` · ${h.httm} HTTM` : ""}${h.belum ? ` · ${h.belum} belum dicatat` : ""}</td>
        <td class="num">${jamMenit(h.menitTerjadwal)}</td><td></td><td></td><td></td>
        <td class="num">${h.menitTerlambat}</td><td class="num">${h.menitPulangCepat}</td><td class="num">${jamMenit(h.menitHadir)}</td><td></td><td></td></tr>`;
    const koreksi = [];
    if (j.terjadwalDikoreksi) koreksi.push(`Jam terjadwal dikoreksi tangan menjadi ${jamMenit(j.terjadwal)} (hitungan ${jamMenit(h.menitTerjadwal)})`);
    if (h.menitBobot) koreksi.push(`Bobot ijin/sakit ${jamMenit(h.menitBobot)} hanya menambah persentase kehadiran: (${jamMenit(j.hadir)} + ${jamMenit(h.menitBobot)}) ÷ ${jamMenit(j.terjadwal)}${j.terjadwal ? ` = ${((j.hadir + h.menitBobot) / j.terjadwal * 100).toFixed(2).replace(".", ",")} %` : ""}. Jam hadir untuk pembiayaan tidak berubah`);
    if (j.hadirDikoreksi) koreksi.push(`Jam hadir dikoreksi tangan menjadi ${jamMenit(j.hadir)} (hitungan ${jamMenit(h.menitHadir)})`);
    if (j.hariHadirDikoreksi) koreksi.push(`Hadir dikoreksi tangan menjadi ${j.hariHadir} hari (hitungan ${h.hadir} hari)`);
    const box = document.getElementById("rincianKoreksi");
    box.hidden = !koreksi.length; box.textContent = koreksi.join(". ");
    // Kepala Sekolah: mode kehadiran dan tombol pengubahnya, hanya di sini.
    const kp = document.getElementById("rincianKepsek");
    kp.hidden = !s.kepsek;
    if (s.kepsek) {
        kp.innerHTML = state.kepsekPenuh
            ? `<b>Kehadiran Kepala Sekolah dianggap penuh (100 %).</b> Setiap hari kerja dihitung hadir sepanjang ketentuan,
               apa pun rekaman fingerprint-nya; Induk Pembiayaan membaca hal yang sama.
               <button type="button" id="rincianKepsekUbah" class="btn btn-ghost btn-kecil">Hitung menurut fingerprint</button>`
            : `<b>Kehadiran Kepala Sekolah dihitung menurut fingerprint</b>, seperti pimpinan lain.
               <button type="button" id="rincianKepsekUbah" class="btn btn-ghost btn-kecil">Kembalikan ke 100 %</button>`;
        kp.querySelector("#rincianKepsekUbah").addEventListener("click", () => ubahModeKepsek(s.guruId));
    }
    document.getElementById("rincianModal").hidden = false;
}
function tutupRincian() { document.getElementById("rincianModal").hidden = true; rincianAktif = null; }

async function unduhRincian() {
    if (!rincianAktif) return;
    try { await muatXLSX(); }   // dimuat saat pertama kali dipakai
    catch (err) { kabar(err.message); return; }
    if (!rincianAktif) return;
    const { s, h, j } = rincianAktif;
    const X = window.XLSX;
    const baris = [
        [`Rincian kehadiran staf — ${s.nama}`],
        [labelStaf(s)],
        [`${tglIndo(state.awal)} – ${tglIndo(state.akhir)}`],
        [],
        ["Tanggal", "Hari", "Ketentuan", "Terjadwal (jam:menit)", "Status", "Masuk", "Pulang", "Terlambat (menit)", "Pulang cepat (menit)", "Jam dihitung (jam:menit)", "Keterangan"],
        ...h.rincian.map((r) => [tglPendek(r.iso), HARI_PENDEK[r.hari], r.ketentuan, r.hariKerja ? jamMenit(r.durasi) : "",
            labelStatus(r.status) || (r.hariKerja ? "belum dicatat" : ""), r.masuk, r.pulang, r.telat || "", r.cepat || "", r.status === "Hadir" ? jamMenit(r.dihitung) : "",
            [r.keterangan, r.catatan, r.sumber === "fingerprint" && r.status ? "fingerprint" : ""].filter(Boolean).join(" · ")]),
        ["Jumlah", "", `${h.hariKerja} hari kerja · ${h.hadir} hadir · ${h.tidak} tidak hadir${h.tidak ? ` (${[h.tk && `${h.tk} tanpa ket.`, h.ijin && `${h.ijin} ijin`, h.sakit && `${h.sakit} sakit`].filter(Boolean).join(", ")})` : ""}${h.httm ? ` · ${h.httm} HTTM` : ""}`, jamMenit(h.menitTerjadwal), "", "", "", h.menitTerlambat, h.menitPulangCepat, jamMenit(h.menitHadir), ""],
    ];
    if (j.terjadwalDikoreksi) baris.push(["Koreksi tangan", "", "Jam terjadwal", jamMenit(j.terjadwal), "", "", "", "", "", "", `hitungan ${jamMenit(h.menitTerjadwal)}`]);
    if (j.hadirDikoreksi) baris.push(["Koreksi tangan", "", "Jam hadir", "", "", "", "", "", "", jamMenit(j.hadir), `hitungan ${jamMenit(h.menitHadir)}`]);
    if (j.hariHadirDikoreksi) baris.push(["Koreksi tangan", "", "Hadir (hari)", "", String(j.hariHadir), "", "", "", "", "", `hitungan ${h.hadir} hari`]);
    baris.push([], [ringkasHariEfektif()],
        [`Ijin bernilai ${BOBOT.Ijin * 100} %, Sakit ${BOBOT.Sakit * 100} %, dan HTTM (penugasan) 100 % dari jam ketentuan hari itu, hanya untuk persentase kehadiran (bukan pembiayaan)${h.menitBobot ? `: bobot ${jamMenit(h.menitBobot)}, % kehadiran = (Jam hadir + bobot) ÷ Jam terjadwal` : ""}. * = jam tidak terekam mesin; satu scan saja: ${TEKS_ASUMSI}; kekurangannya dianggap tanpa keterangan (0 %).`]);
    const ws = X.utils.aoa_to_sheet(baris);
    ws["!cols"] = [{ wch: 9 }, { wch: 6 }, { wch: 13 }, { wch: 12 }, { wch: 14 }, { wch: 7 }, { wch: 7 }, { wch: 10 }, { wch: 12 }, { wch: 14 }, { wch: 40 }];
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, "Rincian");
    const aman = s.nama.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
    X.writeFile(wb, `Rincian_Kehadiran_${aman}_${state.awal}_${state.akhir}.xlsx`);
}

/* Koreksi tangan atas jam terjadwal / jam hadir / hari hadir satu orang untuk
   rentang yang sedang tampil. Kosong, atau sama dengan hitungan, berarti
   koreksinya dicabut; bila tidak ada kolom yang dikoreksi lagi, barisnya dihapus. */
async function simpanKoreksi(input) {
    if (!isUnlocked("kelola")) return;
    const guruId = input.dataset.guru;
    const kolom = input.dataset.kolom;
    const hari = kolom === "harihadir";
    const kunci = { terjadwal: "jam_terjadwal_menit", hadir: "jam_hadir_menit", harihadir: "hari_hadir" }[kolom];
    const hitungan = Number(input.dataset.hitungan);
    const teks = input.value.trim();
    let menit = null;   // untuk hari hadir: jumlah hari
    if (teks) {
        menit = hari ? (/^\d+$/.test(teks) ? Number(teks) : null) : menitDariTeks(teks);
        if (menit == null) {
            kabar(hari ? "Tulis jumlah hari hadir sebagai angka bulat, misalnya 20." : "Tulis dalam bentuk jam:menit, misalnya 152:30 — menitnya 0–59.");
            const v = state.koreksi.get(guruId)?.[kunci] ?? hitungan;
            input.value = hari ? String(v) : jamMenit(v);
            input.focus(); input.select();
            return;
        }
        if (menit === hitungan) menit = null;
    }
    const lama = state.koreksi.get(guruId) || { jam_terjadwal_menit: null, jam_hadir_menit: null, hari_hadir: null };
    const baru = { jam_terjadwal_menit: null, jam_hadir_menit: null, hari_hadir: null, ...lama, [kunci]: menit };
    const kosong = baru.jam_terjadwal_menit == null && baru.jam_hadir_menit == null && baru.hari_hadir == null;
    if (isSupabaseConfigured) {
        const { error } = kosong
            ? await supabaseClient.from(TABEL_KOREKSI).delete().eq("guru_id", guruId).eq("awal", state.awal).eq("akhir", state.akhir)
            : await supabaseClient.from(TABEL_KOREKSI)
                .upsert({ guru_id: guruId, awal: state.awal, akhir: state.akhir, ...baru, diperbarui_pada: new Date().toISOString() },
                        { onConflict: "guru_id,awal,akhir" });
        if (error) { laporError("Gagal menyimpan koreksi jam", error); return; }
    }
    if (kosong) state.koreksi.delete(guruId); else state.koreksi.set(guruId, baru);
    renderRekap();
}

// ---------- Dialog ----------
let pilihanAktif = null;

function pasangModal() {
    const modal = document.getElementById("statusModal");
    document.getElementById("statusTutup").addEventListener("click", tutupPilihan);
    modal.addEventListener("click", (ev) => { if (ev.target === modal) tutupPilihan(); });
    document.addEventListener("keydown", (ev) => {
        if (ev.key !== "Escape") return;
        // Hanya dialog teratas yang ditutup: dialog kehadiran bisa terbuka di atas Rincian.
        if (!modal.hidden) { tutupPilihan(); return; }
        if (!document.getElementById("fingerModal").hidden) { tutupUnggahFinger(); return; }
        if (!document.getElementById("rincianModal").hidden) tutupRincian();
    });
    const rincian = document.getElementById("rincianModal");
    document.getElementById("rincianTutup").addEventListener("click", tutupRincian);
    document.getElementById("rincianUnduh").addEventListener("click", unduhRincian);
    rincian.addEventListener("click", (ev) => { if (ev.target === rincian) tutupRincian(); });
    modal.querySelectorAll(".pilih-hadir button").forEach((b) => b.addEventListener("click", () => simpanStatus(b.dataset.status)));
    document.getElementById("statusHapus").addEventListener("click", () => simpanStatus(""));
}

function bukaPilihan(el) {
    if (!isUnlocked("kelola")) return;
    const tanggal = el.dataset.tanggal, guruId = el.dataset.guru;
    const s = daftarStaf().tampil.find((x) => x.guruId === guruId);
    const d = state.hari.find((x) => x.iso === tanggal);
    if (!s || !d) return;
    const c = cariCatatan(tanggal, guruId);
    // Jam yang diasumsikan dari unggahan: tandanya dipertahankan selama jam
    // itu tidak diubah di dialog ini.
    pilihanAktif = { tanggal, guruId, asumsi: c?.jam_diasumsikan ? { sisi: c.jam_diasumsikan, jam: jam5(c[c.jam_diasumsikan]), asli: c[c.jam_diasumsikan] } : null };

    document.getElementById("statusNama").textContent = s.nama;
    document.getElementById("statusSub").textContent = `${s.jabatan} · ${HARI_FROM_JS_DAY[new Date(tanggal + "T00:00:00").getDay()]}, ${tglIndo(tanggal)}`;
    const k = ketentuanPada(s, d.hari);
    document.getElementById("statusKetentuan").textContent = k?.bekerja
        ? `Ketentuan jam kerja hari ini: ${jam5(k.masuk)}–${jam5(k.pulang)}${k.sumber === "khusus" ? " (jam khusus)" : s.tanpaKetentuan ? " (bawaan sekolah)" : ""}. Ubah bila jamnya berbeda.`
        : "Menurut ketentuan, hari ini bukan hari kerjanya.";
    if (c?.jam_diasumsikan) document.getElementById("statusKetentuan").textContent +=
        ` Jam ${c.jam_diasumsikan} tidak terekam mesin, jadi diasumsikan setengah jam kerja hari itu dari scan ${c.jam_diasumsikan === "pulang" ? "datang" : "pulang"} (hadir 50 %); kekurangannya dianggap tanpa keterangan (0 %). Mengubah jam itu berarti jamnya pasti.`;
    const liburBox = document.getElementById("statusLibur");
    const libur = state.libur.has(tanggal);
    liburBox.hidden = !libur && (!!k?.bekerja || !!s.tanpaHariKerja);
    liburBox.textContent = libur
        ? `Tanggal ini hari libur sekolah${state.libur.get(tanggal) ? ` (${state.libur.get(tanggal)})` : ""}. Isi hanya bila memang bertugas.`
        : "Hari libur kerja orang ini. Isi hanya bila memang bertugas, misalnya lembur.";

    // Belum ada jam tercatat pada hari kerjanya: isi awal dengan ketentuan,
    // operator cukup mengubah yang berbeda. Jam dari mesin (walau hanya
    // salah satu) dibiarkan apa adanya, supaya scan yang hilang tidak
    // tertutup jam ketentuan.
    const isiAwal = k?.bekerja && !c?.masuk && !c?.pulang;
    document.getElementById("statusMasuk").value = jam5(isiAwal ? k.masuk : c?.masuk);
    document.getElementById("statusPulang").value = jam5(isiAwal ? k.pulang : c?.pulang);
    document.getElementById("statusCatatan").value = c?.catatan || "";
    document.getElementById("statusKetDatang").value = c?.ket_datang || "";
    document.getElementById("statusKetPulang").value = c?.ket_pulang || "";
    document.getElementById("statusJedaKeluar").value = jam5(c?.jeda_keluar);
    document.getElementById("statusJedaKembali").value = jam5(c?.jeda_kembali);
    document.getElementById("statusKetJeda").value = c?.ket_jeda || "";
    document.getElementById("statusJedaBlok").open = !!c?.jeda_keluar;
    const terpilih = c ? c.status : "Hadir";
    document.querySelectorAll(".pilih-hadir button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.status === terpilih)));
    document.getElementById("statusHapus").hidden = !c;
    document.getElementById("statusModal").hidden = false;
    document.getElementById("statusMasuk").focus();
}

function tutupPilihan() { document.getElementById("statusModal").hidden = true; pilihanAktif = null; }

// status kosong = catatannya dibatalkan
async function simpanStatus(status) {
    if (!pilihanAktif || !isUnlocked("kelola")) return;
    const { tanggal, guruId, asumsi } = pilihanAktif;
    let masuk = document.getElementById("statusMasuk").value || null;
    let pulang = document.getElementById("statusPulang").value || null;
    const catatan = document.getElementById("statusCatatan").value.trim() || null;
    const ketDatang = document.getElementById("statusKetDatang").value || null;
    const ketPulang = document.getElementById("statusKetPulang").value || null;
    const jedaKeluar = document.getElementById("statusJedaKeluar").value || null;
    const jedaKembali = document.getElementById("statusJedaKembali").value || null;
    const ketJeda = document.getElementById("statusKetJeda").value || null;
    // Jeda keluar di tengah hari hanya bermakna pada hari Hadir dengan jam masuk dan pulang.
    if (status === "Hadir" && (jedaKeluar || jedaKembali)) {
        const salah = !jedaKeluar || !jedaKembali ? "Isi jam keluar dan jam kembali."
            : jedaKeluar >= jedaKembali ? "Jam kembali harus sesudah jam keluar."
            : !masuk || !pulang ? "Isi jam masuk dan jam pulang dulu; jeda harus berada di antaranya."
            : jedaKeluar < masuk || jedaKembali > pulang ? "Jeda harus berada di antara jam masuk dan jam pulang." : "";
        if (salah) { kabar(salah); return; }
    }
    tutupPilihan();

    const lama = cariCatatan(tanggal, guruId);
    if (!status) {
        if (lama) await hapusCatatan(lama);
        render();
        return;
    }
    // Yang disunting tangan berarti sumbernya manual, walau semula dari
    // mesin — supaya jejak siapa yang menentukan angkanya tidak hilang.
    const jamBaru = { masuk, pulang };
    const tetapDiasumsikan = status === "Hadir" && asumsi && jamBaru[asumsi.sisi] && jam5(jamBaru[asumsi.sisi]) === asumsi.jam;
    // Jam asumsi yang tidak diubah disimpan apa adanya, termasuk detiknya (mis. 11:02:30).
    if (tetapDiasumsikan) { if (asumsi.sisi === "masuk") masuk = asumsi.asli; else pulang = asumsi.asli; }
    const isi = { tanggal, guru_id: guruId, status, masuk: status === "Hadir" ? masuk : null,
                  pulang: status === "Hadir" ? pulang : null, sumber: "manual", catatan,
                  jam_diasumsikan: tetapDiasumsikan ? asumsi.sisi : null,
                  ket_datang: status === "Hadir" ? ketDatang : null, ket_pulang: status === "Hadir" ? ketPulang : null,
                  jeda_keluar: status === "Hadir" ? jedaKeluar : null, jeda_kembali: status === "Hadir" ? jedaKembali : null,
                  ket_jeda: status === "Hadir" && jedaKeluar ? ketJeda : null };
    if (!isSupabaseConfigured) {
        if (lama) Object.assign(lama, isi); else state.catatan.push({ id: "D" + Date.now(), ...isi });
        render(); return;
    }
    const { data, error } = await supabaseClient.from(TABEL).upsert(isi, { onConflict: "tanggal,guru_id" }).select().single();
    if (error) { laporError("Gagal menyimpan kehadiran staf", error); return; }
    if (lama) Object.assign(lama, data); else state.catatan.push(data);
    render();
}

async function hapusCatatan(baris) {
    if (isSupabaseConfigured) {
        const { error } = await supabaseClient.from(TABEL).delete().eq("id", baris.id);
        if (error) { laporError("Gagal membatalkan catatan", error); return; }
    }
    state.catatan = state.catatan.filter((c) => c !== baris);
}

// ---------- Simpan / batalkan sekaligus ----------
/* Hari kerja yang belum punya catatan, sebagai Hadir. Hari libur kerja dan
   hari libur sekolah dilewati: sekali tekan tidak boleh mencatat kedatangan
   yang tidak pernah terjadi — untuk upah harian itu uang yang tidak pernah
   dikonfirmasi. */
function draf(tampil) {
    const out = [];
    for (const s of tampil) for (const d of state.hari) {
        if (!s.perluCatat || (s.kepsek && state.kepsekPenuh) || !bekerjaPada(s, d) || cariCatatan(d.iso, s.guruId)) continue;
        out.push({ tanggal: d.iso, guru_id: s.guruId, status: "Hadir", sumber: "manual" });
    }
    return out;
}

async function simpanBelumTercatat() {
    if (!isUnlocked("kelola") || !catatanSiap()) return;
    const baru = draf(daftarStaf().tampil);
    if (!baru.length) return;
    if (state.hari.length > 1 || baru.length > 1) {
        if (!confirm(`Simpan ${baru.length} catatan kehadiran staf sebagai HADIR pada ${tglIndo(state.awal)} – ${tglIndo(state.akhir)}?\n\n`
            + "Yang sudah tercatat tidak diubah. Setiap baris ikut terhitung di Induk Pembiayaan.")) return;
    }
    if (!isSupabaseConfigured) {
        baru.forEach((b, i) => state.catatan.push({ id: "D" + Date.now() + i, ...b }));
        render(); return;
    }
    let tersimpan = 0;
    for (let i = 0; i < baru.length; i += 200) {
        const { data, error } = await supabaseClient.from(TABEL).insert(baru.slice(i, i + 200)).select();
        if (error) { laporError("Gagal menyimpan kehadiran staf", error); break; }
        state.catatan.push(...(data || []));
        tersimpan += (data || []).length;
    }
    render();
    if (tersimpan) kabar(`${tersimpan} catatan kehadiran staf disimpan sebagai Hadir.`);
}

async function batalkanSemua() {
    if (!isUnlocked("kelola") || !catatanSiap() || !state.catatan.length) return;
    const n = state.catatan.length;
    // Pengaman (26 Oktober 2026, sesudah 245 catatan Oktober terhapus tanpa
    // sengaja): ringkasan siapa saja yang kena, lalu jumlah catatannya harus
    // diketik ulang. Satu klik OK tidak cukup lagi.
    const nMesin = state.catatan.filter((c) => c.sumber === "fingerprint").length;
    const perOrang = new Map();
    for (const c of state.catatan) perOrang.set(c.guru_id, (perOrang.get(c.guru_id) || 0) + 1);
    const namaOrang = (id) => state.guru.find((g) => g.id === id)?.nama || id;
    const daftar = [...perOrang.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([id, k]) => `• ${namaOrang(id)}: ${k}`).join("\n")
        + (perOrang.size > 8 ? `\n• … dan ${perOrang.size - 8} orang lain` : "");
    const ketik = window.prompt(`HAPUS ${n} catatan kehadiran staf milik ${perOrang.size} orang pada ${tglIndo(state.awal)} – ${tglIndo(state.akhir)}?\n\n`
        + `${daftar}\n\n`
        + (nMesin ? `Termasuk ${nMesin} rekaman fingerprint. ` : "")
        + "Yang dihapus tidak bisa dikembalikan dari aplikasi; harus dicatat atau diunggah ulang.\n\n"
        + `Untuk melanjutkan, ketik angka ${n}:`);
    if (ketik == null) return;
    if (ketik.trim() !== String(n)) { kabar(`Dibatalkan: angka yang diketik bukan ${n}. Tidak ada catatan yang dihapus.`); return; }
    if (isSupabaseConfigured) {
        const id = state.catatan.map((c) => c.id);
        for (let i = 0; i < id.length; i += 200) {
            const { error } = await supabaseClient.from(TABEL).delete().in("id", id.slice(i, i + 200));
            if (error) { laporError("Gagal membatalkan catatan", error); return; }
        }
    }
    state.catatan = [];
    render();
    kabar(`${n} catatan kehadiran staf dalam rentang ini dibatalkan.`);
}

// ---------- Unggah rekaman mesin fingerprint ----------
/* Berkas ekspor mesin: satu baris per orang per tanggal, kolom No. ID, Nama,
   Tanggal, Scan Masuk, Scan Pulang, Absent. Aturan pembacaannya:
     ada scan (masuk atau pulang)  -> Hadir, jamnya ikut tersimpan
     tanpa scan dan Absent = True  -> Tidak Hadir — kecuali hari libur sekolah
                                      atau hari libur kerja orang itu (mesin
                                      tidak tahu kalender sekolah)
     tanpa scan dan tanpa Absent   -> dilewati (mesin tidak menjadwalkannya)
   Scan masuk yang sama persis dengan scan pulang berarti mesin menghitung
   satu sidik jari dua kali; jam pulangnya dianggap tidak ada.
   Hanya satu scan (aturan 28 Oktober 2026) — diterapkan saat menyimpan,
   apa pun kolom tempat scan itu berada di berkas:
     scan <= pertengahan jadwal kerja -> scan datang; pulang = datang + setengah jam kerja
     scan >  pertengahan jadwal kerja -> scan pulang; masuk  = pulang − setengah jam kerja
   (scan di luar jadwal dihitung dari jam jadwal)
   (jam kerja orang itu pada hari itu; lihat CADANGAN_SATU_SCAN)
   dan jam_diasumsikan mencatat sisi mana yang diasumsikan; kekurangan
   menit di sisi itu terhadap ketentuan dianggap tanpa keterangan (0 %). */
const detikDari = (t) => { const [h, m, s] = String(t || "").split(":").map(Number); return h * 3600 + (m || 0) * 60 + (s || 0); };
const jamDariDetik = (d) => { d = Math.min(86399, Math.max(0, Math.round(d)));
    return [Math.floor(d / 3600), Math.floor(d / 60) % 60, d % 60].map((x) => String(x).padStart(2, "0")).join(":"); };
/* Satu scan -> { masuk, pulang, asumsi }: sisi yang hilang = scan ±
   setengah jadwal kerja k, dengan scan dipatok ke dalam jadwal (detik,
   karena setengah jam kerja bisa berakhir di :30). */
function lengkapiSatuScan(scan, k) {
    const ada = k?.bekerja !== false && k?.masuk && k?.pulang && detikDari(k.pulang) > detikDari(k.masuk);
    const a = detikDari(ada ? k.masuk : CADANGAN_SATU_SCAN.masuk), b = detikDari(ada ? k.pulang : CADANGAN_SATU_SCAN.pulang);
    const tengah = (a + b) / 2, setengah = (b - a) / 2, s = detikDari(jam5(scan));
    return s > tengah ? { masuk: jamDariDetik(Math.min(s, b) - setengah), pulang: jam5(scan), asumsi: "masuk" }
                      : { masuk: jam5(scan), pulang: jamDariDetik(Math.max(s, a) + setengah), asumsi: "pulang" };
}
let unggahan = null;   // hasil pembacaan berkas yang sedang ditinjau di modal

const normalNama = (n) => String(n || "").split(",")[0].replace(/\(.*?\)/g, " ")
    .replace(/^((dra?s?|dr|h|hj|ir|prof|kh|ust|ustadz|ustadzah)\.?\s+)+/i, "")
    .toLowerCase().replace(/[^a-z ]+/g, " ").trim().replace(/\s+/g, " ");

/* Tebakan awal dari nama di mesin: nama lengkap yang sama, atau — bila mesin
   hanya mencatat satu kata — satu-satunya guru aktif yang nama depannya
   itu. Dua kandidat atau lebih berarti tidak ditebak; petugas yang memilih. */
function tebakGuru(namaMesin) {
    const target = normalNama(namaMesin);
    if (!target) return null;
    const aktif = state.guru.filter((g) => g.status_aktif === "Aktif");
    let cocok = aktif.filter((g) => normalNama(g.nama) === target);
    if (cocok.length !== 1 && !target.includes(" ")) cocok = aktif.filter((g) => normalNama(g.nama).split(" ")[0] === target);
    return cocok.length === 1 ? cocok[0].id : null;
}

function jamDari(v) {
    if (v === "" || v == null) return null;
    if (v instanceof Date) return isNaN(v) ? null : `${String(v.getHours()).padStart(2, "0")}:${String(v.getMinutes()).padStart(2, "0")}`;
    if (typeof v === "number") { const mnt = Math.round((v % 1) * 1440); return `${String(Math.floor(mnt / 60)).padStart(2, "0")}:${String(mnt % 60).padStart(2, "0")}`; }
    const m = String(v).trim().match(/^(\d{1,2})[:.](\d{2})/);
    return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}
function tanggalDari(v) {
    if (v instanceof Date) return isNaN(v) ? null : isoDari(v);
    if (typeof v === "number") { const d = window.XLSX.SSF.parse_date_code(v); return d ? `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}` : null; }
    const t = String(v).trim();
    let m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);
    if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? m[0] : null;
}

function uraiEksporMesin(m) {
    const cari = (b, ...nama) => { for (const n of nama) { const i = b.indexOf(n); if (i >= 0) return i; } return -1; };
    let k = null;
    for (let i = 0; i < Math.min(m.length, 40) && !k; i++) {
        const b = m[i].map((v) => String(v).trim().toLowerCase());
        const noId = cari(b, "no. id", "no.id", "no id", "ac-no.", "ac-no", "id"), tgl = cari(b, "tanggal", "date");
        if (noId >= 0 && tgl >= 0) k = { baris: i, noId, tgl, nama: cari(b, "nama", "name"), emp: cari(b, "emp no.", "emp no", "no."),
            masuk: cari(b, "scan masuk", "clock in", "check-in", "check in", "masuk"), pulang: cari(b, "scan pulang", "clock out", "check-out", "check out", "pulang"),
            absen: cari(b, "absent", "absen", "alpa") };
    }
    if (!k) throw new Error('Baris judul kolom tidak ditemukan. Berkas harus punya kolom "No. ID" dan "Tanggal" — unggah ekspor mesin, bukan matriks rekap.');
    if (k.masuk < 0 || k.pulang < 0) throw new Error('Kolom "Scan Masuk" dan "Scan Pulang" tidak ditemukan di berkas ini.');

    const orang = new Map();
    let nBaris = 0, awal = null, akhir = null;
    for (const r of m.slice(k.baris + 1)) {
        const noId = String(r[k.noId] ?? "").trim();
        const tanggal = tanggalDari(r[k.tgl]);
        if (!noId || !tanggal) continue;
        const masuk = jamDari(r[k.masuk]);
        let pulang = jamDari(r[k.pulang]);
        if (pulang && pulang === masuk) pulang = null;
        const absen = k.absen >= 0 && /^(true|1|ya|y|x)$/i.test(String(r[k.absen]).trim());
        const status = masuk || pulang ? "Hadir" : absen ? "Tidak Hadir" : null;
        if (!orang.has(noId)) orang.set(noId, { noId, emp: k.emp >= 0 ? String(r[k.emp] ?? "").trim() : "", nama: String(k.nama >= 0 ? r[k.nama] : "").trim(), hari: [], hadir: 0, absen: 0 });
        const o = orang.get(noId);
        o.hari.push({ tanggal, masuk, pulang, status });
        if (status === "Hadir") o.hadir++; else if (status === "Tidak Hadir") o.absen++;
        nBaris++;
        if (!awal || tanggal < awal) awal = tanggal;
        if (!akhir || tanggal > akhir) akhir = tanggal;
    }
    if (!nBaris) throw new Error("Tidak ada baris rekaman yang terbaca di bawah judul kolom.");
    return { orang: [...orang.values()].sort((a, b) => (Number(a.noId) || 0) - (Number(b.noId) || 0) || a.noId.localeCompare(b.noId)), nBaris, awal, akhir };
}

async function bacaBerkasMesin(file) {
    await muatXLSX();   // dimuat saat pertama kali mengunggah, bukan saat halaman dibuka
    return new Promise((selesai, gagal) => {
        const fr = new FileReader();
        fr.onerror = () => gagal(new Error("Berkas tidak bisa dibaca."));
        fr.onload = (e) => {
            try {
                const wb = window.XLSX.read(new Uint8Array(e.target.result), { type: "array", cellDates: true });
                const ws = wb.Sheets[wb.SheetNames[0]];
                selesai(uraiEksporMesin(window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" })));
            } catch (err) { gagal(err); }
        };
        fr.readAsArrayBuffer(file);
    });
}

function pasangModalFinger() {
    const modal = document.getElementById("fingerModal");
    document.getElementById("unggahFinger").addEventListener("click", bukaUnggahFinger);
    document.getElementById("fingerTutup").addEventListener("click", tutupUnggahFinger);
    modal.addEventListener("click", (ev) => { if (ev.target === modal) tutupUnggahFinger(); });
    document.getElementById("fingerBerkas").addEventListener("change", pilihBerkasFinger);
    document.getElementById("fingerSimpan").addEventListener("click", simpanUnggahan);
    document.getElementById("fingerTemplate").addEventListener("click", (ev) => { ev.preventDefault(); unduhTemplateFinger(); });
    document.getElementById("fingerPrompt").addEventListener("click", (ev) => { ev.preventDefault(); unduhPromptFinger(); });
    document.getElementById("fingerTabel").addEventListener("change", (ev) => {
        if (ev.target.tagName === "SELECT") { perbaruiBarisFinger(ev.target.closest("tr")); perbaruiTombolFinger(); }
    });
}

/* Template dan prompt: bentuk paling sederhana yang dibaca uraiEksporMesin
   — enam kolom, satu baris per orang per tanggal. Dipakai bila mesinnya
   lain atau laporannya sudah diolah, dengan ChatGPT (atau tangan) sebagai
   pengubah bentuk. Nama kolom di sini harus sama persis dengan yang dicari
   uraiEksporMesin. */
const KOLOM_TEMPLATE = ["No. ID", "Nama", "Tanggal", "Scan Masuk", "Scan Pulang", "Absent"];
const PROMPT_FINGER = `Saya punya berkas keluaran mesin absensi fingerprint (terlampir). Ubah menjadi SATU berkas Excel (.xlsx) dengan format yang TEPAT seperti di bawah, karena akan diunggah ke aplikasi sekolah yang membaca kolom berdasarkan namanya.

Sheet pertama. Baris pertama adalah judul kolom, dengan ejaan dan urutan persis:
No. ID | Nama | Tanggal | Scan Masuk | Scan Pulang | Absent

Aturan isi:
1. Satu baris = satu orang pada satu tanggal. Tidak boleh ada baris judul laporan, rekap, total, atau baris kosong di antara data.
2. No. ID = nomor identitas pengguna di mesin (bukan nomor urut baris). Angka saja, dan tetap sama untuk orang yang sama.
3. Nama = nama sebagaimana tertulis di mesin, tanpa diubah.
4. Tanggal dalam format dd/mm/yyyy sebagai teks, contoh 03/08/2026.
5. Scan Masuk dan Scan Pulang dalam jam 24 jam HH:MM, contoh 06:27. Kosongkan bila tidak ada rekaman. Bila ada lebih dari dua scan, ambil yang paling awal untuk Scan Masuk dan yang paling akhir untuk Scan Pulang.
6. Bila hanya ada SATU scan pada hari itu, jangan mengisi keduanya dan jangan menebak jam yang lain. Bila sumber sudah memisahkan jam masuk dan jam pulang (kolom atau keterangan masuk/pulang, Check In/Check Out), ikuti sumber. Bila sumber tidak memisahkannya, isi ke salah satu kolom saja (Scan Masuk bila ragu). Aplikasi sendiri yang menentukan datang atau pulang dan melengkapi jam yang hilang.
7. Absent diisi True hanya bila pada hari kerja itu orangnya tidak punya scan sama sekali; selain itu kosongkan. Jangan menulis False.
8. Sertakan semua orang dan semua tanggal yang ada di berkas sumber, termasuk hari tanpa scan (Absent = True). Jangan menambah tanggal yang tidak ada di sumber dan jangan menebak jam.
9. Jangan mengubah, menyingkat, atau menerjemahkan nama kolom.

Berikan hasilnya sebagai berkas .xlsx yang bisa diunduh, lalu tulis ringkasan singkat: jumlah orang, rentang tanggal, jumlah baris, dan jumlah baris yang hanya punya satu scan (berapa di Scan Masuk, berapa di Scan Pulang).`;

function unduhBerkas(blob, nama) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = nama;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function unduhTemplateFinger() {
    try { await muatXLSX(); }   // dimuat saat pertama kali dipakai
    catch (err) { pesanFinger(err.message); return; }
    const X = window.XLSX;
    const wb = X.utils.book_new();
    const rekaman = X.utils.aoa_to_sheet([
        KOLOM_TEMPLATE,
        ["2", "YUYUN WAHYUNI", "30/07/2026", "06:27", "16:36", ""],
        ["2", "YUYUN WAHYUNI", "31/07/2026", "", "", "True"],
        ["11", "Firman", "30/07/2026", "06:17", "", ""],
        ["11", "Firman", "31/07/2026", "", "15:40", ""],
    ]);
    rekaman["!cols"] = [{ wch: 8 }, { wch: 24 }, { wch: 12 }, { wch: 11 }, { wch: 12 }, { wch: 8 }];
    X.utils.book_append_sheet(wb, rekaman, "Rekaman");
    const petunjuk = X.utils.aoa_to_sheet([
        ["Template unggah rekaman fingerprint — Kehadiran Guru → Kehadiran Staf"],
        [],
        ["Isi sheet Rekaman: satu baris per orang per tanggal. Empat baris contoh di sana boleh dihapus."],
        ["Kolom", "Isi"],
        ["No. ID", "Nomor pengguna di mesin. Dipetakan ke guru sekali saat unggah pertama, lalu diingat."],
        ["Nama", "Nama sebagaimana terdaftar di mesin (hanya untuk memudahkan pemetaan)."],
        ["Tanggal", "dd/mm/yyyy, contoh 03/08/2026. Tanggal Excel juga terbaca."],
        ["Scan Masuk", "Jam 24 jam HH:MM, contoh 06:27. Kosong bila tidak ada scan masuk."],
        ["Scan Pulang", "Jam 24 jam HH:MM. Kosong bila tidak ada scan pulang. Satu scan saja: isi di salah satu kolom saja, jangan keduanya."],
        ["Absent", "True bila tidak ada scan sama sekali pada hari kerja itu; selain itu kosong."],
        [],
        ["Yang dilakukan aplikasi:"],
        ["• Ada scan (masuk atau pulang) → Hadir, jamnya ikut tersimpan."],
        ["• Hanya satu scan → hari itu dianggap hadir 50 %. Scan sampai pertengahan jadwal = scan datang, jam pulang = jam datang + setengah jam kerja. Sesudahnya = scan pulang, jam masuk = jam pulang − setengah jam kerja."],
        ["  Senin–Kamis (06:25–15:40): pertengahan 11:02:30, setengahnya 277,5 menit. Jumat (06:25–14:25): pertengahan 10:25, setengahnya 240 menit. Datang sebelum 06:25 dihitung dari 06:25; pulang sesudah jam pulang dihitung dari jam pulang."],
        ["  Kekurangan menitnya terhadap ketentuan jam kerja dianggap tanpa keterangan (0 %). Jam yang diasumsikan ditandai * di aplikasi."],
        ["• Absent = True tanpa scan → Tanpa Keterangan, kecuali hari libur sekolah atau hari libur kerja orang itu."],
        ["  Bila ternyata ijin (10 % hadir) atau sakit (20 % hadir), ubah di aplikasi dengan mengetuk selnya."],
        ["• Tanpa scan dan tanpa Absent → baris dilewati."],
        ["• Nama kolom harus persis; urutan kolom bebas; kolom lain diabaikan."],
    ]);
    petunjuk["!cols"] = [{ wch: 14 }, { wch: 92 }];
    X.utils.book_append_sheet(wb, petunjuk, "Petunjuk");
    X.writeFile(wb, "Template_Fingerprint_Kehadiran_Staf.xlsx");
}

function unduhPromptFinger() {
    unduhBerkas(new Blob([PROMPT_FINGER], { type: "text/plain;charset=utf-8" }), "Prompt_ChatGPT_Konversi_Fingerprint.txt");
}

function bukaUnggahFinger() {
    if (!isUnlocked("kelola")) return;
    unggahan = null;
    const berkas = document.getElementById("fingerBerkas");
    berkas.value = "";
    document.getElementById("fingerIsi").hidden = true;
    document.getElementById("fingerPesan").hidden = true;
    document.getElementById("fingerSimpan").disabled = true;
    document.getElementById("fingerTimpa").checked = false;
    document.getElementById("fingerModal").hidden = false;
    berkas.focus();
}
function tutupUnggahFinger() { document.getElementById("fingerModal").hidden = true; unggahan = null; }

function pesanFinger(teks, tampil = true) {
    const el = document.getElementById("fingerPesan");
    el.textContent = teks; el.hidden = !tampil;
}

async function pilihBerkasFinger(ev) {
    const file = ev.target.files?.[0];
    document.getElementById("fingerIsi").hidden = true;
    document.getElementById("fingerSimpan").disabled = true;
    unggahan = null;
    if (!file) return;
    pesanFinger("Membaca berkas…");
    try {
        unggahan = await bacaBerkasMesin(file);
    } catch (err) { pesanFinger(`Berkas tidak bisa dipakai: ${err.message || err}`); return; }
    pesanFinger("", false);
    renderTabelFinger();
}

function opsiGuru() {
    return state.guru.filter((g) => g.status_aktif === "Aktif")
        .map((g) => `<option value="${esc(g.id)}">${esc(g.nama)}</option>`).join("");
}

function renderTabelFinger() {
    const { orang, nBaris, awal, akhir } = unggahan;
    const nHari = new Set(orang.flatMap((o) => o.hari.map((h) => h.tanggal))).size;
    document.getElementById("fingerRingkas").textContent =
        `${orang.length} pengguna mesin · ${nBaris} baris · ${nHari} tanggal, ${tglIndo(awal)} – ${tglIndo(akhir)}.`;
    const opsi = opsiGuru();
    const tbody = document.querySelector("#fingerTabel tbody");
    tbody.innerHTML = orang.map((o) => {
        const peta = state.peta.get(o.noId);
        const tebakan = !peta ? tebakGuru(o.nama) : null;
        const nilai = peta ? (peta.abaikan ? "__abaikan" : (peta.guru_id || "")) : (tebakan || "");
        return `<tr data-no-id="${esc(o.noId)}">
            <td class="num">${esc(o.noId)}</td>
            <td>${esc(o.nama || "—")}${o.emp ? `<span class="tebakan">Emp No. ${esc(o.emp)}</span>` : ""}</td>
            <td class="num">${o.hadir}</td><td class="num">${o.absen}</td>
            <td><select data-nilai="${esc(nilai)}">
                <option value="">— belum dipilih: dilewati —</option>
                <option value="__abaikan">Abaikan (tidak dicatat)</option>
                ${opsi}</select>
                ${tebakan ? '<span class="tebakan">tebakan dari nama — periksa</span>' : peta?.guru_id || peta?.abaikan ? '<span class="tebakan">dari unggahan sebelumnya</span>' : ""}
                <label class="ukur-hari" title="Bagi yang bukan pemegang tugas Staf: hari kerjanya mengikuti jam kerja bawaan sekolah sehingga persentase kehadirannya dihitung di Kehadiran Staf">
                  <input type="checkbox" class="ukur" ${peta?.ukur_hari_kerja ? "checked" : ""}> hitung hari kerja (jam kerja bawaan)</label></td>
        </tr>`;
    }).join("");
    tbody.querySelectorAll("select").forEach((sel) => { sel.value = sel.dataset.nilai; if (sel.value !== sel.dataset.nilai) sel.value = ""; });
    tbody.querySelectorAll("tr").forEach(perbaruiBarisFinger);
    // Kotak centang hanya berarti bagi guru yang bukan Staf: pemegang tugas
    // Staf sudah punya hari kerja sendiri dari Data Induk.
    const staf = new Set(state.jamKerja.map((r) => r.guru_id));
    const aturUkur = (tr) => {
        const v = tr.querySelector("select").value;
        const label = tr.querySelector(".ukur-hari");
        label.hidden = !v || v === "__abaikan" || staf.has(v);
    };
    tbody.querySelectorAll("tr").forEach((tr) => { aturUkur(tr); tr.querySelector("select").addEventListener("change", () => aturUkur(tr)); });
    document.getElementById("fingerIsi").hidden = false;
    perbaruiTombolFinger();
}

function perbaruiBarisFinger(tr) {
    const v = tr.querySelector("select").value;
    tr.classList.toggle("belum", !v);
    tr.classList.toggle("abaikan", v === "__abaikan");
}
function perbaruiTombolFinger() {
    const pilihan = [...document.querySelectorAll("#fingerTabel select")].map((s) => s.value);
    const dipetakan = pilihan.filter((v) => v && v !== "__abaikan").length;
    const tombol = document.getElementById("fingerSimpan");
    tombol.disabled = !unggahan || !dipetakan;
    tombol.textContent = dipetakan ? `Simpan rekaman ${dipetakan} orang` : "Pilih dulu guru untuk tiap No. ID";
}

async function simpanUnggahan() {
    if (!unggahan || !isUnlocked("kelola")) return;
    if (!isSupabaseConfigured) { pesanFinger("Belum terhubung ke Supabase — unggahan tidak bisa disimpan."); return; }
    const berkas = unggahan;
    const timpaManual = document.getElementById("fingerTimpa").checked;
    const pilihan = new Map([...document.querySelectorAll("#fingerTabel tr[data-no-id]")]
        .map((tr) => [tr.dataset.noId, tr.querySelector("select").value]));
    const ukur = new Map([...document.querySelectorAll("#fingerTabel tr[data-no-id]")]
        .map((tr) => [tr.dataset.noId, !tr.querySelector(".ukur-hari").hidden && tr.querySelector(".ukur").checked]));
    const tombol = document.getElementById("fingerSimpan");
    tombol.disabled = true; tombol.textContent = "Menyimpan…";
    const gagal = (konteks, err) => { laporError(konteks, err); perbaruiTombolFinger(); };

    // 1. Peta No. ID -> guru, diingat untuk unggahan berikutnya.
    const peta = berkas.orang.map((o) => {
        const v = pilihan.get(o.noId) || "";
        return { no_id: o.noId, nama_mesin: o.nama || null, guru_id: v && v !== "__abaikan" ? v : null, abaikan: v === "__abaikan",
                 ukur_hari_kerja: !!ukur.get(o.noId), diperbarui_pada: new Date().toISOString() };
    });
    {
        const { error } = await supabaseClient.from("kg_fingerprint_pengguna").upsert(peta, { onConflict: "no_id" });
        if (error) return gagal("Gagal menyimpan peta pengguna mesin fingerprint", error);
        peta.forEach((p) => state.peta.set(p.no_id, p));
    }

    // 2. Kalender sekolah, jam kerja tiap orang, dan catatan yang sudah ada
    //    dalam rentang berkas — bukan rentang layar, yang bisa berbeda.
    const guruIds = [...new Set(peta.filter((p) => p.guru_id).map((p) => p.guru_id))];
    const [libur, jk, lama] = await Promise.all([
        supabaseClient.from("kg_hari_libur").select("tanggal").gte("tanggal", berkas.awal).lte("tanggal", berkas.akhir),
        supabaseClient.from("v_jam_kerja_guru").select("guru_id, hari, bekerja, masuk, pulang").in("guru_id", guruIds),
        // Berhalaman: bila terpotong di 1.000 baris, catatan manual yang tidak terbaca bisa tertimpa rekaman fingerprint.
        ambilSemua(() => supabaseClient.from(TABEL).select("id, tanggal, guru_id, sumber").gte("tanggal", berkas.awal).lte("tanggal", berkas.akhir).in("guru_id", guruIds).order("id")),
    ]);
    if (libur.error) return gagal("Gagal memuat hari libur", libur.error);
    if (jk.error) return gagal("Gagal memuat jam kerja staf", jk.error);
    if (lama.error) return gagal("Gagal memuat catatan yang sudah ada", lama.error);
    const liburSet = new Set((libur.data || []).map((l) => l.tanggal));
    const kerja = new Map();   // guru_id -> Map(hari -> bekerja)
    const jamOrang = new Map();   // guru_id -> Map(hari -> ketentuan), untuk satu scan
    for (const r of jk.data || []) {
        if (!kerja.has(r.guru_id)) { kerja.set(r.guru_id, new Map()); jamOrang.set(r.guru_id, new Map()); }
        kerja.get(r.guru_id).set(r.hari, !!r.bekerja);
        jamOrang.get(r.guru_id).set(r.hari, { bekerja: !!r.bekerja, masuk: r.masuk, pulang: r.pulang });
    }
    const ada = new Map((lama.data || []).map((c) => [c.tanggal + "|" + c.guru_id, c]));

    // 3. Baris rekaman menjadi catatan.
    const isi = [];
    const n = { hadir: 0, tidak: 0, kosong: 0, libur: 0, manual: 0, dilewati: 0, asumsi: 0 };
    for (const o of berkas.orang) {
        const p = peta.find((x) => x.no_id === o.noId);
        if (!p.guru_id) { n.dilewati += o.hari.length; continue; }
        for (const h of o.hari) {
            if (!h.status) { n.kosong++; continue; }
            if (h.status === "Tidak Hadir") {
                const hari = HARI_FROM_JS_DAY[new Date(h.tanggal + "T00:00:00").getDay()];
                const bekerja = kerja.get(p.guru_id)?.get(hari);
                if (liburSet.has(h.tanggal) || bekerja === false) { n.libur++; continue; }
            }
            const sebelumnya = ada.get(h.tanggal + "|" + p.guru_id);
            if (sebelumnya && sebelumnya.sumber === "manual" && !timpaManual) { n.manual++; continue; }
            // Satu scan saja: datang/pulang ditentukan pertengahan jam kerja
            // orang itu hari itu, jam yang hilang = scan ± setengah jam kerja.
            let masuk = h.status === "Hadir" ? h.masuk : null, pulang = h.status === "Hadir" ? h.pulang : null, asumsi = null;
            if ((masuk && !pulang) || (!masuk && pulang)) {
                const hari = HARI_FROM_JS_DAY[new Date(h.tanggal + "T00:00:00").getDay()];
                const k = jamOrang.get(p.guru_id)?.get(hari) || state.jamBawaan.get(hari);
                ({ masuk, pulang, asumsi } = lengkapiSatuScan(masuk || pulang, k));
            }
            if (asumsi) n.asumsi++;
            isi.push({ tanggal: h.tanggal, guru_id: p.guru_id, status: h.status, masuk, pulang,
                       sumber: "fingerprint", catatan: null, jam_diasumsikan: asumsi,
                       ket_datang: null, ket_pulang: null, jeda_keluar: null, jeda_kembali: null, ket_jeda: null });
            if (h.status === "Hadir") n.hadir++; else n.tidak++;
        }
    }
    for (let i = 0; i < isi.length; i += 200) {
        const { error } = await supabaseClient.from(TABEL).upsert(isi.slice(i, i + 200), { onConflict: "tanggal,guru_id" });
        if (error) return gagal("Gagal menyimpan rekaman fingerprint", error);
    }

    // 4. Tampilkan rentang berkasnya, supaya hasilnya langsung terlihat.
    tutupUnggahFinger();
    if (hariRentang(berkas.awal, berkas.akhir).length < MAKS_HARI) {
        state.awal = berkas.awal; state.akhir = berkas.akhir;
        document.getElementById("tglAwal").value = state.awal;
        document.getElementById("tglAkhir").value = state.akhir;
    }
    await muatRentang();
    const rincian = [
        `${n.hadir} hadir`, `${n.tidak} tanpa keterangan`,
        n.asumsi ? `${n.asumsi} hanya satu scan, jam lainnya diasumsikan scan ± setengah jam kerja hari itu, hadir 50 % (ditandai *)` : "",
        n.manual ? `${n.manual} dilewati karena sudah dicatat manual` : "",
        n.libur ? `${n.libur} tanpa scan pada hari libur dilewati` : "",
        n.kosong ? `${n.kosong} baris tanpa rekaman dilewati` : "",
        n.dilewati ? `${n.dilewati} baris milik pengguna yang diabaikan/belum dipilih` : "",
    ].filter(Boolean).join(", ");
    kabar(`Rekaman fingerprint ${tglIndo(berkas.awal)} – ${tglIndo(berkas.akhir)} tersimpan: ${isi.length} catatan (${rincian}).`);
}


function kabar(pesan) {
    document.getElementById("kabarBanner")?.remove();
    const box = document.createElement("div");
    box.id = "kabarBanner"; box.className = "error-banner kabar";
    box.innerHTML = `${esc(pesan)}<button type="button" class="error-close" aria-label="Tutup">×</button>`;
    const main = document.querySelector("main");
    main.insertBefore(box, main.firstChild);
    box.querySelector(".error-close").addEventListener("click", () => box.remove());
    setTimeout(() => { if (box.isConnected) box.remove(); }, 9000);
}

boot().catch((err) => laporError("Gagal memuat halaman", err));
