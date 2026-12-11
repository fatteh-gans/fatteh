-- FattsXion website controls managed from the Telegram owner bot.
-- Run once in Supabase Dashboard > SQL Editor.

alter table public.bot_control_settings
  add column if not exists website_config jsonb not null default '{
    "siteName":"DARKSOUL",
    "tagline":"ENTER THE DARK · WHERE ANSWERS AWAKEN",
    "heroCaption":"WELCOME TO THE DARKSIDE · DARKSOUL AI",
    "whatsappUrl":"https://wa.me/6285773060834",
    "telegramUrl":"https://t.me/fattehxxyz",
    "danaNumber":"0895 0201 2689",
    "qrisImageUrl":"https://raw.githubusercontent.com/fatteh-gans/fatteh/main/qris-dana.png",
    "videoUrl":"video.mp4",
    "channelUrl":"https://whatsapp.com/channel/0029VbCTdaj3LdQcZBgUAH2L",
    "footerText":"© 2026 DarkSoul · BORN FROM THE DARK"
  }'::jsonb;

update public.bot_control_settings
set website_config = coalesce(website_config, '{}'::jsonb) || '{
  "siteName":"DARKSOUL",
  "tagline":"ENTER THE DARK · WHERE ANSWERS AWAKEN",
  "heroCaption":"WELCOME TO THE DARKSIDE · DARKSOUL AI",
  "whatsappUrl":"https://wa.me/6285773060834",
  "telegramUrl":"https://t.me/fattehxxyz",
  "danaNumber":"0895 0201 2689",
  "qrisImageUrl":"https://raw.githubusercontent.com/fatteh-gans/fatteh/main/qris-dana.png",
  "videoUrl":"video.mp4",
  "channelUrl":"https://whatsapp.com/channel/0029VbCTdaj3LdQcZBgUAH2L",
  "footerText":"© 2026 DarkSoul · BORN FROM THE DARK"
}'::jsonb
where id = 1;
