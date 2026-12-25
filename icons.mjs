#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const client = resolve(process.env.OC_REPO ?? join(here, '..', 'openclient'));
const store = resolve(join(here, '..', 'extensions'));
const assets = join(client, 'src', 'assets');
const { chromium } = createRequire(join(client, 'node_modules', '/'))('playwright-core');

const COLORS = {
  navy: '#1d5a75', blue: '#418db0', green: '#3f9b4c', orange: '#e0862a', red: '#d0473a',
  purple: '#7d59a8', teal: '#2c9c8f', yellow: '#e2b21c', pink: '#d0699c', grey: '#7d878d',
};
const ICONS = [
  [join(client, 'extensions/settings/icon.png'), 'toolbar-com/icon_pixel_3.png', 'navy'],
  [join(client, 'extensions/start/icon.png'), 'navigator-com/create_room.png', 'green'],
  [join(client, 'extensions/packets/icon.png'), 'window-manager-com/me_menu_me_mail.png', 'orange'],
  [join(store, 'extensions/admin-mode/icon.png'), 'window-manager-com/bottom_bar_buildersclub.png', 'purple'],
  [join(store, 'extensions/chatlog/icon.png'), 'window-manager-com/messenger_notification_icon.png', 'yellow'],
  [join(store, 'extensions/auto-greet/icon.png'), 'window-manager-com/word_quiz_thum_up_big.png', 'teal'],
  [join(store, 'extensions/room-export/icon.png'), 'window-manager-com/vault_earnings_icon_levelprogression.png', 'blue'],
  [join(store, 'extensions/no-typing/icon.png'), 'avatar-render-lib/user_muted.png', 'grey'],
  [join(store, 'extensions/mod-tools/icon.png'), 'inventory-com/fx_icon_102.png', 'red'],
  [join(store, 'extensions/room-info/icon.png'), 'window-manager-com/me_menu_me_rooms.png', 'teal'],
  [join(store, 'extensions/outfits/icon.png'), 'window-manager-com/me_menu_me_clothing.png', 'pink'],
  [join(store, 'extensions/furni-finder/icon.png'), 'window-manager-com/vault_earnings_icon_roombundle.png', 'orange'],
  [join(store, 'extensions/catalog-watch/icon.png'), 'window-manager-com/vault_earnings_icon_marketplace.png', 'blue'],
  [join(store, 'extensions/wired-overview/icon.png'), 'window-manager-com/bottom_bar_wired_menu.png', 'navy'],
  [join(store, 'extensions/trade-blocker/icon.png'), 'window-manager-com/extended_profile_block_icon.png', 'grey', 48, 2],
  [join(store, 'extensions/market-average/icon.png'), 'room-object-visualization-lib/variablefx_icon_cash.png', 'green'],
  [join(store, 'extensions/plant-care/icon.png'), 'room-object-visualization-lib/variablefx_icon_ranch_sapling.png', 'teal', 48, 2],
  [join(store, 'extensions/packet-triggers/icon.png'), 'window-manager-com/prog_menu_daily_tasks.png', 'yellow'],
];

const draw = (glyph, color, SIZE, scale = 1) => {
  const small = SIZE < 32;
  const mix = (hex, to, amount) => {
    const from = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
    return `rgb(${from.map((value) => Math.round(value + (to - value) * amount)).join(',')})`;
  };
  const inset = (y, by) => {
    const edge = Math.min(y, SIZE - 1 - y);
    const cut = edge === 0 ? (small ? 1 : 2) : edge === 1 && !small ? 1 : 0;
    return Math.max(cut, by) + (edge < by ? SIZE : 0);
  };
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const paint = canvas.getContext('2d');
  const row = (y, from, fill) => {
    if (from >= SIZE / 2) return;
    paint.fillStyle = fill;
    paint.fillRect(from, y, SIZE - 2 * from, 1);
  };
  for (let y = 0; y < SIZE; y++) row(y, inset(y, 0), '#0b0b0b');
  for (let y = 1; y < SIZE - 1; y++) row(y, inset(y, 1), y === 1 ? mix(color, 255, 0.45) : y === SIZE - 2 ? mix(color, 0, 0.3) : y < SIZE / 2 ? mix(color, 255, 0.12) : color);
  for (let y = 2; y < SIZE - 2; y++) {
    const x = inset(y, 1);
    paint.fillStyle = mix(color, 255, 0.3);
    paint.fillRect(x, y, 1, 1);
    paint.fillStyle = mix(color, 0, 0.2);
    paint.fillRect(SIZE - 1 - x, y, 1, 1);
  }
  const probe = document.createElement('canvas');
  probe.width = glyph.width;
  probe.height = glyph.height;
  const look = probe.getContext('2d');
  look.drawImage(glyph, 0, 0);
  const data = look.getImageData(0, 0, glyph.width, glyph.height).data;
  let [left, top, right, bottom] = [glyph.width, glyph.height, -1, -1];
  for (let y = 0; y < glyph.height; y++)
    for (let x = 0; x < glyph.width; x++)
      if (data[(y * glyph.width + x) * 4 + 3] > 16) [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
  const [w, h] = [right - left + 1, bottom - top + 1];
  const [x, y] = [Math.floor((SIZE - w * scale) / 2), Math.floor((SIZE - h * scale) / 2)];
  const shadow = document.createElement('canvas');
  shadow.width = w;
  shadow.height = h;
  const dark = shadow.getContext('2d');
  dark.drawImage(glyph, left, top, w, h, 0, 0, w, h);
  dark.globalCompositeOperation = 'source-in';
  dark.fillStyle = 'rgba(0,0,0,0.28)';
  dark.fillRect(0, 0, w, h);
  paint.imageSmoothingEnabled = false;
  paint.drawImage(shadow, x + 1, y + (small ? 1 : 2), w * scale, h * scale);
  paint.drawImage(glyph, left, top, w, h, x, y, w * scale, h * scale);
  return canvas.toDataURL('image/png');
};

const NAV = [
  ['extensions', 'toolbar-com/icon_pixel_3.png', 'navy'],
  ['store', 'window-manager-com/common_small_coin.png', 'yellow'],
  ['updates', 'user-defined-room-events-com/rotate_cw.png', 'green'],
  ['settings', 'window-manager-com/wired_chests_gear_icon.png', 'grey'],
  ['log', 'window-manager-com/tools_file_icon.png', 'blue'],
  ['send', 'catalog-com/ctlg_arrow_next.png', 'orange'],
  ['repeat', 'window-manager-com/help_chat_review_decision_waiting_1.png', 'teal'],
].map(([name, glyph, color]) => [join(tmpdir(), `nav-${name}.png`), glyph, color, 22]);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage();
const made = [];
for (const [target, glyph, color, size = 48, scale = 1] of process.argv.includes('--nav') ? NAV : ICONS) {
  const source = `data:image/png;base64,${readFileSync(join(assets, glyph)).toString('base64')}`;
  const url = await page.evaluate(async ([source, color, size, scale, code]) => {
    const glyph = new Image();
    glyph.src = source;
    await glyph.decode();
    return new Function('glyph', 'color', 'size', 'scale', `return (${code})(glyph, color, size, scale);`)(glyph, color, size, scale);
  }, [source, COLORS[color], size, scale, draw.toString()]);
  made.push([target, url]);
  if (!process.argv.includes('--preview')) writeFileSync(target, Buffer.from(url.split(',')[1], 'base64'));
}
if (process.argv.includes('--preview')) {
  const sheet = made.map(([target, url]) => `<figure><img src="${url}"><img src="${url}" class="big"><figcaption>${target.split('/').at(-2)}</figcaption></figure>`).join('');
  await page.setContent(`<style>body{background:#e9e9e1;font:11px sans-serif;display:flex;flex-wrap:wrap;gap:8px;padding:8px;margin:0}figure{margin:0;text-align:center;width:150px}img{image-rendering:pixelated;margin:4px}.big{width:96px}</style>${sheet}`);
  await page.setViewportSize({ width: 820, height: 600 });
  await page.screenshot({ path: process.argv[process.argv.indexOf('--preview') + 1], fullPage: true });
}
await browser.close();
console.log(`${made.length} icons`);
