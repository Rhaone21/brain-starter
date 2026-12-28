# Brain Starter

Sistem "second brain" untuk AI coding agent. Catatan disimpan sebagai file Markdown di komputermu sendiri (vault Obsidian), dan agent bisa mencarinya dari folder proyek mana pun.

Repo ini hanya berisi sistemnya. Folder catatannya kosong dan diisi olehmu.

## Yang kamu dapat

- **Server MCP `om`**: `search`, `recall`, `expand`, `remember`, `record_work`.
- **Recall otomatis**: setiap prompt dicocokkan dengan catatan lama. Kalau ada yang relevan, agent diberi petunjuk catatannya.
- **Sinkron memori Claude Code** ke vault, supaya memori satu proyek bisa dicari dari proyek lain.
- **Command `/om-*`** di dalam vault, misalnya `/om-standup`, `/om-dump`, `/om-wrap-up`.
- **Brain graph**: tampilan hubungan antar catatan di browser, tanpa internet.
- **Template** catatan kerja.

## Cara kerjanya

```mermaid
flowchart TD
    A([Kamu menulis prompt]) --> B{Ada catatan lama<br/>yang cocok?}
    B -->|Ada| C[Hook recall memberi agent<br/>petunjuk catatannya]
    B -->|Tidak ada| D
    C --> D[Agent mengerjakan tugas]
    D <-->|search, recall, expand| M[Server MCP om]
    M <--> I[(Indeks pencarian lokal<br/>QMD)]
    I --- V[(Vault<br/>file Markdown)]
    D --> E{Ada hal baru<br/>yang layak diingat?}
    E -->|Pelajaran umum| F[remember<br/>memories/]
    E -->|Hasil kerja proyek| G[record_work<br/>inbox/]
    E -->|Tidak| H([Selesai])
    F --> V
    G --> V
    K[Memori Claude Code<br/>~/.claude] -->|disalin otomatis| V
    V -.->|dipakai lagi di<br/>sesi berikutnya| B
```

1. **Mengingat.** Sebelum agent mulai, prompt-mu dicocokkan dengan catatan lama. Yang dikirim ke agent hanya petunjuk lokasi catatannya, maksimal tiga per prompt. Kalau tidak ada yang cocok, tidak ada yang ditambahkan.
2. **Bekerja.** Agent membuka catatan yang relevan atau mencari sendiri lewat server `om`.
3. **Mencatat.** Keputusan, jebakan, dan hasil kerja disimpan ke vault, lalu bisa ditemukan di sesi berikutnya, termasuk dari proyek dan agent lain.

Langkah recall otomatis berlaku di Claude Code dan Gemini CLI. Di agent lain, agent mencari sendiri lewat `om`.

Isi vault:

| Folder | Isi |
|---|---|
| `brain/` | tujuan, keputusan, pola, dan jebakan |
| `memories/` | pelajaran yang dicatat agent lewat `remember` |
| `inbox/` | catatan hasil kerja lewat `record_work`, menunggu dirapikan |
| `work/` | catatan proyek yang aktif dan arsipnya |
| `org/`, `perf/` | orang, tim, dan catatan pencapaian |
| `reference/` | dokumen dan panduan |

## Dukungan agent

| Agent | Cari dan catat (`om`) | Recall otomatis tiap prompt | Sinkron memori |
|---|---|---|---|
| Claude Code | ya | ya | ya |
| Gemini CLI | ya | ya | tidak |
| Codex CLI | ya | tidak, mengandalkan instruksi di `AGENTS.md` | tidak |
| Agent lain yang mendukung MCP | ya, konfigurasi manual | tidak | tidak |

## Pasang

Butuh [Node.js](https://nodejs.org) 22.13 ke atas, git, dan minimal satu agent di atas. Python 3 dipakai untuk sinkron memori Claude. [Obsidian](https://obsidian.md) opsional, untuk membaca catatan dengan nyaman.

```bash
git clone https://github.com/Rhaone21/brain-starter.git my-brain
cd my-brain
node install.mjs --dry-run   # lihat dulu apa yang akan diubah
node install.mjs
```

Tanpa git: unduh ZIP dari tombol **Code > Download ZIP**, ekstrak, lalu jalankan dua perintah terakhir.

Pilih lokasi folder yang tetap, karena konfigurasi agent menunjuk ke sana. Kalau foldernya dipindah, hapus pengaturan lama (lihat [Lepas](#lepas)) dan jalankan `node install.mjs` lagi.

Model pencarian lokal diunduh saat pertama kali dipakai, totalnya sekitar 2,6 GB. Pencarian pertama bisa lebih dari satu menit.

Setelah itu buka ulang agent-mu, lalu coba:

> ingat: proyek ini memakai pnpm, bukan npm

> cek brain, apa yang sudah kita putuskan soal proyek ini?

Isi juga `brain/North Star.md` dengan tujuan dan fokusmu.

### Yang diubah installer

| Agent | File |
|---|---|
| Claude Code | server `om` (lewat `claude mcp add`), `~/.claude/settings.json`, `~/.claude/CLAUDE.md`, `~/.claude/skills/obsidian-brain/SKILL.md` |
| Codex CLI | server `om` (lewat `codex mcp add`), `~/.codex/AGENTS.md` |
| Gemini CLI | `~/.gemini/settings.json`, `~/.gemini/GEMINI.md` |

Isi lama tidak dihapus. File yang diubah installer disalin dulu ke `<nama file>.bak-brain`. Installer juga memasang paket npm global `@tobilu/qmd` kalau belum ada; lewati dengan `--no-qmd`.

### Agent lain

Tambahkan ini ke konfigurasi MCP agent-mu, lalu salin isi `share/instructions.md` ke file instruksinya dan ganti `{{VAULT}}` dengan path vault:

```json
{
  "mcpServers": {
    "om": {
      "command": "node",
      "args": ["/path/ke/my-brain/.claude/scripts/om-mcp.mjs"]
    }
  }
}
```

## Jaga privasi catatanmu

Sesudah dipakai, folder ini berisi catatan pribadimu, termasuk salinan `~/.claude/CLAUDE.md` dan memori Claude Code.

- **Jangan push vault yang sudah terisi ke repo publik.** Untuk cadangan, pakai repo private milikmu sendiri.
- **Jangan simpan password, token, atau API key** di catatan.
- **Jangan bagikan `brain-graph.html`.** File itu memuat isi semua catatanmu.
- Pencarian berjalan lokal. Tetapi catatan yang dibaca agent ikut terkirim ke penyedia model agent tersebut.
- `node install.mjs --session-notes` menyimpan isi prompt-mu ke vault setiap sesi Claude Code selesai. Fitur ini mati secara bawaan.

## Perintah lain

```bash
sh .scripts/brain-graph/open.sh                # buka brain graph
python3 .scripts/export-claude-memory.py       # sinkron memori Claude secara manual
node .scripts/brain-graph/build.mjs            # buat brain-graph.html tanpa membukanya
```

Matikan recall otomatis dengan variabel lingkungan `OM_RECALL=off`.

## Perbarui

Simpan dulu catatanmu, lalu tarik versi baru:

```bash
git add -A && git commit -m "catatan"
git pull --no-rebase
```

## Lepas

1. Jalankan `claude mcp remove -s user om` dan `codex mcp remove om`. Untuk Gemini, hapus `om` dari `mcpServers` di `~/.gemini/settings.json`.
2. Hapus hook yang menyebut `recall-hook.ts`, `export-claude-memory.py`, dan `session-note.py` dari `settings.json` Claude dan Gemini.
3. Hapus blok di antara `brain-starter:start` dan `brain-starter:end` dari `CLAUDE.md`, `AGENTS.md`, dan `GEMINI.md`.
4. Hapus folder `~/.claude/skills/obsidian-brain`.

Catatanmu tetap ada di folder vault.

## Kredit dan lisensi

Dasarnya [obsidian-mind](https://github.com/breferrari/obsidian-mind) buatan Brenno Ferrari (MIT). Dokumentasi aslinya ada di [README.upstream.md](README.upstream.md) dan [ARCHITECTURE.md](ARCHITECTURE.md). Kalau butuh template Zettelkasten, ambil sendiri dari [Obsidian-Templates](https://github.com/groepl/Obsidian-Templates) buatan Edmund Gröpl.

Tambahan di repo ini: installer, recall otomatis tiap prompt, sinkron memori Claude, catatan sesi, dan brain graph. Lisensinya juga [MIT](LICENSE).
