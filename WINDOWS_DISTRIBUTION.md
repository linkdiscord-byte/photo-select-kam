# Windows Distribution & Code Signing Guide — PhotoSelect AI

Panduan ini menjelaskan cara membuild installer Windows (`.exe` NSIS dan `.msi` WiX), melakukan **Authenticode Code Signing**, memverifikasi tanda tangan digital serta **SHA-256 checksum**, dan merilis versi baru **PhotoSelect AI**.

---

## 1. Ringkasan Konfigurasi Build & Metadata

Seluruh identitas aplikasi disinkronkan di tiga berkas:

- `package.json`: `"name": "photoselect-ai"`, `"version": "0.1.0"`
- `src-tauri/Cargo.toml`: `name = "photo-select-ai"`, `[[bin]] name = "PhotoSelectAI"`, `version = "0.1.0"`, `description = "AI-Powered Photo Selection Application"`, `authors = ["PhotoSelect AI"]`
- `src-tauri/tauri.conf.json`:
  - `productName`: `PhotoSelect AI`
  - `mainBinaryName`: `PhotoSelectAI` (menghasilkan `PhotoSelectAI.exe`)
  - `bundle.targets`: `["nsis", "msi"]`
  - `bundle.publisher`: `PhotoSelect AI`
  - `bundle.copyright`: `Copyright © 2026 PhotoSelect AI`
  - `bundle.shortDescription`: `AI-Powered Photo Selection Application`
  - `bundle.windows.nsis.installMode`: `currentUser` (instalasi di `%LOCALAPPDATA%` tanpa mewajibkan hak Administrator)
  - `bundle.windows.digestAlgorithm`: `sha256` dengan RFC 3161 timestamp (`tsp: true`)

> **Catatan Identitas Penerbit:** Nilai `publisher` pada `tauri.conf.json` saat ini diisi `PhotoSelect AI`. Jika Anda membeli sertifikat OV/EV atas nama badan usaha atau nama perorangan lain, perbarui `bundle.publisher` agar selaras dengan Subject sertifikat resmi Anda. Aplikasi **tidak** mengklaim berstatus *signed* sebelum ditandatangani dengan sertifikat valid.

---

## 2. Cara Build Installer di Windows

### Prasyarat Lokal (Windows 10/11)
1. **Node.js 20+** dan **npm**
2. **Rust toolchain (`stable`)** dengan target `x86_64-pc-windows-msvc`
3. **Visual Studio Build Tools** (Desktop development with C++)
4. **Windows 10/11 SDK** (menyertakan `signtool.exe` untuk proses code signing & verifikasi)

### Build Mode Unsigned (Tanpa Sertifikat)
Jika belum memiliki sertifikat code signing, build tetap berjalan normal dalam mode **unsigned**:

```powershell
npm install
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-windows.ps1
```

Hasil build akan disalin ke folder `dist-release/`:
- `PhotoSelect AI_0.1.0_x64-setup.exe` (NSIS installer, mode *per-user* tanpa hak Administrator)
- `PhotoSelect AI_0.1.0_x64_en-US.msi` (WiX MSI installer)
- `SHA256SUMS.txt` (daftar checksum SHA-256 terverifikasi)
- `BUILD_MANIFEST.json` (`signingStatus: "unsigned"`)

---

## 3. Cara Mendapatkan Sertifikat Code Signing Resmi

Untuk distribusi aplikasi Windows profesional, sertifikat harus diterbitkan oleh **Certificate Authority (CA)** yang dipercaya oleh Microsoft Root Certificate Program:

1. **Jenis Sertifikat**:
   - **Standard / OV (Organization Validation) Code Signing** atau **Individual Validation**: memverifikasi identitas organisasi atau developer individu.
   - **EV (Extended Validation) Code Signing**: memerlukan verifikasi legal yang lebih ketat dan umumnya langsung tersimpan di perangkat keras/cloud HSM.
   - **Cloud Signing (contoh: Microsoft Azure Trusted Signing / DigiCert KeyLocker / SSL.com eSigner / Sectigo / GlobalSign)**: solusi modern sejak aturan CA/B Forum 2023 yang mewajibkan private key disimpan di modul FIPS 140-2 Level 2+ (USB token atau Cloud HSM), bukan file `.pfx` biasa yang mudah bocor.

2. **Yang TIDAK Boleh Dilakukan**:
   - **Jangan** membuat sertifikat *self-signed* lalu mengklaim aplikasi memiliki penerbit tepercaya. Windows tetap menganggapnya tidak tepercaya dan `signtool verify /pa /v` akan gagal.
   - **Jangan** pernah menyimpan file `.pfx`, `.p12`, `.key`, atau password sertifikat di dalam repository Git.

---

## 4. Cara Mengatur GitHub Secrets

Untuk CI/CD otomatis di `.github/workflows/main.yml`, simpan kredensial pada **GitHub Repository Settings → Secrets and variables → Actions**:

| Nama Secret | Wajib untuk Signing? | Deskripsi |
| --- | --- | --- |
| `WINDOWS_CERTIFICATE` | Ya (jika pakai PFX) | Isi file `.pfx` yang sudah di-encode menjadi **Base64** satu baris. |
| `WINDOWS_CERTIFICATE_PASSWORD` | Ya (jika PFX berpassword) | Password untuk membuka file `.pfx`. |
| `WINDOWS_CERTIFICATE_THUMBPRINT` | Alternatif (Store / HSM) | SHA-1 thumbprint sertifikat jika memakai sertifikat yang terpasang di Windows Certificate Store / runner HSM. |
| `WINDOWS_TIMESTAMP_URL` | Opsional | URL server timestamp RFC 3161 (default: `http://timestamp.digicert.com`, alternatif: `http://timestamp.sectigo.com`). |

### Cara Encode `.pfx` ke Base64 di PowerShell
```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\aman\sertifikat.pfx")) | Set-Clipboard
```
Tempel hasil clipboard ke secret `WINDOWS_CERTIFICATE`, lalu hapus jejak file `.pfx` dari direktori kerja.

---

## 5. Cara Melakukan Code Signing

### Otomatis di GitHub Actions
Workflow `.github/workflows/main.yml` mendeteksi apakah secret `WINDOWS_CERTIFICATE` atau `WINDOWS_CERTIFICATE_THUMBPRINT` tersedia:
- **Jika tersedia**: pipeline menandatangani `PhotoSelectAI.exe`, uninstaller internal, installer `.exe`, dan installer `.msi` menggunakan **SHA-256** dan **RFC 3161 timestamp** via `scripts/sign-windows.ps1`.
- **Jika tidak tersedia**: build tetap sukses dan menghasilkan artifact bernama `PhotoSelect-AI-Windows-unsigned` dengan status `UNSIGNED` yang eksplisit.

### Manual / Lokal di Windows
Menggunakan file `.pfx` lokal (tanpa menyimpannya ke repo):
```powershell
$env:WINDOWS_CERTIFICATE_PATH = "D:\Vault\CompanyCodeSign.pfx"
$env:WINDOWS_CERTIFICATE_PASSWORD = "<password-sertifikat>"
$env:WINDOWS_TIMESTAMP_URL = "http://timestamp.digicert.com"

powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-windows.ps1 -RequireSigned
```

Atau menggunakan sertifikat dari Windows Certificate Store / USB Token (`thumbprint`):
```powershell
$env:WINDOWS_CERTIFICATE_THUMBPRINT = "A1B2C3D4E5F6..."
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-windows.ps1 -RequireSigned
```

---

## 6. Cara Memverifikasi Tanda Tangan Digital & Checksum

### A. Verifikasi Authenticode dengan `signtool`
Jalankan pada executable utama dan file installer:
```powershell
signtool verify /pa /v "src-tauri\target\release\PhotoSelectAI.exe"
signtool verify /pa /v "dist-release\PhotoSelect AI_0.1.0_x64-setup.exe"
signtool verify /pa /v "dist-release\PhotoSelect AI_0.1.0_x64_en-US.msi"
```
Jika valid, output akan menampilkan `Successfully verified` beserta rantai sertifikat CA resmi dan timestamp RFC 3161.

Atau gunakan PowerShell:
```powershell
Get-AuthenticodeSignature "dist-release\PhotoSelect AI_0.1.0_x64-setup.exe" | Format-List
```

### B. Verifikasi SHA-256 Checksum (`SHA256SUMS.txt`)
Bandingkan hash file yang diunduh dengan `SHA256SUMS.txt`:
```powershell
Get-FileHash "dist-release\PhotoSelect AI_0.1.0_x64-setup.exe" -Algorithm SHA256
Get-Content "dist-release\SHA256SUMS.txt"
```
Atau menggunakan `certutil`:
```cmd
certutil -hashfile "dist-release\PhotoSelect AI_0.1.0_x64-setup.exe" SHA256
```

---

## 7. Cara Membuat Release Baru

1. Pastikan seluruh pengujian frontend dan backend lulus:
   ```powershell
   npm run lint
   npm run build
   cargo test --manifest-path src-tauri/Cargo.toml
   ```
2. Naikkan versi secara konsisten (misalnya `0.2.0`) di keempat tempat berikut:
   - `package.json` (`"version": "0.2.0"`)
   - `src-tauri/Cargo.toml` (`version = "0.2.0"`)
   - `src-tauri/tauri.conf.json` (`"version": "0.2.0"`)
   - `src/components/TopBar.tsx` (label versi UI `v0.2.0`)
3. Commit perubahan dan buat tag Git berawalan `v`:
   ```bash
   git tag v0.2.0
   git push origin main --tags
   ```
4. GitHub Actions akan membuild installer Windows, menjalankan code signing (jika secrets terpasang), memverifikasi `signtool`, menghasilkan `SHA256SUMS.txt`, dan membuat **draft GitHub Release** yang siap ditinjau sebelum dipublikasikan.

---

## 8. Perbedaan Installer Signed vs Unsigned

| Aspek | Installer Unsigned | Installer Signed (Sertifikat CA Resmi) |
| --- | --- | --- |
| **Identitas Penerbit di UAC / Properties** | Menampilkan *Unknown publisher* | Menampilkan nama organisasi/penerbit terverifikasi dan tab *Digital Signatures* |
| **Integritas Biner** | Hanya dapat dicek manual lewat `SHA256SUMS.txt` | Dilindungi tanda tangan kriptografis SHA-256; modifikasi 1 byte merusak tanda tangan |
| **Validitas Jangka Panjang** | Tidak ada timestamp | Tetap valid meski sertifikat kedaluwarsa berkat RFC 3161 timestamp |
| **Windows Defender SmartScreen** | Umumnya menampilkan peringatan *"Windows protected your PC"* | Memberikan identitas kriptografis terverifikasi; namun **reputasi SmartScreen tetap dibangun bertahap** dari riwayat unduhan/penggunaan (sertifikat OV baru pun dapat memicu SmartScreen di awal distribusi, sedangkan EV/Azure Trusted Signing membantu mempercepat pembentukan reputasi, tanpa jaminan bebas peringatan 100%). |
