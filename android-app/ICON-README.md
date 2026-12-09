# DarkSoul AI launcher icon

The Android app already has a temporary dark-purple placeholder icon, so the project can build without a logo.

## Add your final logo (one file only)

1. Open the repository folder `android-app/logo/`.
2. Upload one **square PNG** image named exactly `ic_launcher.png`.
3. Run the **Build DarkSoul AI APK** workflow in GitHub Actions (or push the image to the repository).

The build automatically creates all five Android icon sizes:

- mdpi: 48 × 48
- hdpi: 72 × 72
- xhdpi: 96 × 96
- xxhdpi: 144 × 144
- xxxhdpi: 192 × 192

You do not need to resize the logo yourself. Use a square image with the logo centered and some clear space around its edges. If the file is absent, the build keeps the placeholder icon.

Source image path: `android-app/logo/ic_launcher.png`
