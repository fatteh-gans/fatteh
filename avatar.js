import { TalkingAvatar } from "@interviewflowai/talking-avatar";

const container = document.getElementById("talkingAvatarContainer");
const fallback = document.getElementById("avatarFallbackPhoto");
const stateText = document.getElementById("avatarStateText");

if (container) {
  let avatar;

  try {
    avatar = new TalkingAvatar({
      container,
      onError(error) {
        console.error("[Syaaa Avatar]", error);
        if (stateText) stateText.textContent = "Avatar 3D gagal dimuat · periksa koneksi";
      }
    });

    await avatar.ready;
    if (fallback) fallback.hidden = true;
    avatar.setStatus("listening");

    // Expose a small lifecycle hook for the existing DarkSoul page.
    window.darksoulTalkingAvatar = avatar;
    window.dispatchEvent(new CustomEvent("darksoul-avatar-ready"));

    if (stateText) {
      stateText.textContent = "Syaaa 3D aktif · menunggu audio untuk lip-sync";
    }
  } catch (error) {
    console.error("[Syaaa Avatar] Gagal inisialisasi:", error);
    if (stateText) stateText.textContent = "Avatar 3D belum dapat dimuat";
  }

  window.addEventListener("pagehide", () => {
    avatar?.dispose();
    delete window.darksoulTalkingAvatar;
  }, { once: true });
}
