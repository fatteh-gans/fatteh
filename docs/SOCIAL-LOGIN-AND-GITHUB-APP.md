# Setup Login Sosial dan Integrasi GitHub FattsXion

## Login Google dan GitHub
1. Buka Supabase Dashboard > Authentication > URL Configuration.
2. Set Site URL menjadi https://fattsxion.my.id.
3. Tambahkan Redirect URLs:
   - https://fattsxion.my.id/
   - https://www.fattsxion.my.id/
   - https://fatteh-gans.github.io/
4. Buka Authentication > Sign In / Providers.
5. Aktifkan Google dan GitHub, lalu isi OAuth Client ID dan Client Secret masing-masing.
6. Gunakan callback URL yang ditampilkan Supabase pada halaman provider sebagai callback di Google Cloud dan GitHub OAuth App.
7. Pastikan environment variables Vercel berisi SUPABASE_URL dan SUPABASE_PUBLISHABLE_KEY (atau SUPABASE_ANON_KEY), lalu redeploy.

## Akses semua repository oleh AI
Login GitHub di atas hanya autentikasi pengguna. Untuk memberi AI akses repository, buat GitHub App terpisah:
1. GitHub > Settings > Developer settings > GitHub Apps > New GitHub App.
2. Set callback/setup URL sesuai endpoint integrasi yang akan dipasang pada tahap berikutnya.
3. Pilih izin Repository permissions: Metadata (read-only) dan Contents (read-only) untuk tahap awal.
4. Saat menginstal GitHub App, pilih All repositories jika memang ingin semua repository akun dapat diakses.
5. Jangan menaruh private key, client secret, atau installation token di HTML, JavaScript browser, atau chat.

Penting: tahap GitHub App belum aktif hanya dengan mengaktifkan Login with GitHub. Akses repo memerlukan backend terpisah, penyimpanan installation ID yang aman, dan token instalasi sementara. Perubahan file/commit perlu izin tulis dan konfirmasi eksplisit sebelum dijalankan.
