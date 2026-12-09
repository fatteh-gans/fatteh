# DarkSoul AI launcher icon

The manifest already points to `@mipmap/ic_launcher`. A temporary vector icon is included so the Android project builds before the final logo is added.

## Replace with your own logo

Create these folders under `app/src/main/res/` and put a square PNG named exactly `ic_launcher.png` in each:

| Folder | PNG dimensions |
|---|---:|
| mipmap-mdpi | 48 × 48 |
| mipmap-hdpi | 72 × 72 |
| mipmap-xhdpi | 96 × 96 |
| mipmap-xxhdpi | 144 × 144 |
| mipmap-xxxhdpi | 192 × 192 |

Keep the same filename in every folder. Once these PNG files are committed, Android will use the matching density-specific image instead of the temporary vector icon. Then run the **Build DarkSoul AI APK** workflow again in GitHub Actions.
