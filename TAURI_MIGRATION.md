# PhotoSelect AI - Dokumentasi Migrasi Tauri 2

## Pendahuluan
Proyek ini dikembangkan menggunakan React + TypeScript sebagai frontend. Agar siap menjadi aplikasi desktop Windows, proyek ini perlu dibungkus dengan Tauri 2.

## Struktur Proyek
- `/src`: Frontend React (Antarmuka pengguna).
- `/src-tauri`: Backend Rust (Integrasi sistem, pemrosesan file, akses API lokal).

## Langkah Persiapan (Local Development)

### 1. Instalasi Dependensi
Pastikan Rust dan Node.js sudah terinstal di komputer Anda.

```bash
# Di root folder proyek
npm install
```

### 2. Inisialisasi Tauri 2
```bash
# Jalankan perintah ini untuk menambahkan Tauri ke proyek
npm run tauri init
```

### 3. Konfigurasi Backend (Rust)
Untuk pemrosesan file, Anda akan membutuhkan crate berikut di `src-tauri/Cargo.toml`:
```toml
[dependencies]
tauri = { version = "2.0.0", features = [] }
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"
# Tambahkan crate untuk pemrosesan file/gambar di sini
image = "0.24" 
```

## Pengembangan MVP (Local Machine)

### File System API (Tauri)
Gunakan perintah `invoke` dari frontend untuk memanggil fungsi Rust:

**Frontend (`src/components/Sidebar.tsx`):**
```typescript
import { invoke } from '@tauri-apps/api/core';

async function handlePickFolder() {
  const path = await invoke('select_folder');
  console.log(path);
}
```

**Backend (`src-tauri/src/lib.rs`):**
```rust
#[tauri::command]
fn select_folder() -> String {
    // Implementasi dialog picker Windows
    "C:/Path/To/Photos".to_string()
}
```

## Proses Build
Untuk membuat installer Windows (.exe):

```bash
npm run tauri build
```
Hasil installer akan berada di `src-tauri/target/release/bundle/msi/` atau `exe/`.

## Catatan Penting
- **Jangan gunakan Gemini API:** Semua logika deteksi foto (blur, brightness) harus diimplementasikan di Rust menggunakan pustaka lokal (seperti `image` atau `opencv` untuk Rust).
- **Performa:** Gunakan `tokio` (asynchronous runtime di Rust) untuk pemrosesan batch agar UI tidak membeku.
