/**
 * 拾光 RSS — E2E 本地 mock 媒体库
 *
 * 所有文章配图 / 封面 / 订阅源图标都由本文件内联生成 SVG，不依赖任何外网资源，
 * 也不依赖本地二进制图片，保证 E2E 与截图在离线环境可重复生成。
 *
 * 画面风格对齐产品视觉方向：纸感暖白 × 森林绿 × 陶土橙。
 */

const FONT_SERIF = "Georgia, 'Times New Roman', 'Songti SC', 'SimSun', serif";
const FONT_SANS = "'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif";

function svg(body, { w = 1200, h = 675, bg = '#f4ecdd' } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img">
<defs>
  <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f9efdd"/><stop offset="1" stop-color="#efd9b8"/></linearGradient>
  <linearGradient id="warm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f7e9d2"/><stop offset="1" stop-color="#e9c9a4"/></linearGradient>
  <linearGradient id="forest" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f7a5f"/><stop offset="1" stop-color="#183d30"/></linearGradient>
  <linearGradient id="night" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22302b"/><stop offset="1" stop-color="#14211c"/></linearGradient>
  <linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d8e0dc"/><stop offset="1" stop-color="#aebfba"/></linearGradient>
  <linearGradient id="rain" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5f7180"/><stop offset="1" stop-color="#33434e"/></linearGradient>
  <radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#ffd98f" stop-opacity="0.95"/><stop offset="0.6" stop-color="#ffcf7a" stop-opacity="0.35"/><stop offset="1" stop-color="#ffcf7a" stop-opacity="0"/></radialGradient>
</defs>
<rect width="${w}" height="${h}" fill="${bg}"/>
${body}
</svg>`;
}

const ART = {
  /* 书桌、台灯、摊开的书与一杯热茶 */
  'inline-reading': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#warm)"/>
  <circle cx="960" cy="120" r="240" fill="url(#glow)" opacity="0.55"/>
  <rect x="0" y="470" width="1200" height="205" fill="#b9774f"/>
  <rect x="0" y="470" width="1200" height="14" fill="#a5653f" opacity="0.55"/>
  <rect x="700" y="150" width="300" height="320" rx="10" fill="#fbf3e4" opacity="0.72"/>
  <rect x="720" y="170" width="260" height="280" rx="6" fill="#f7e3c3" opacity="0.7"/>
  <path d="M700 150 L850 300 L1000 150" fill="none" stroke="#c9a273" stroke-width="6" opacity="0.5"/>
  <ellipse cx="470" cy="500" rx="330" ry="36" fill="#7c4a2e" opacity="0.28"/>
  <path d="M240 430 Q470 360 700 430 L700 500 Q470 450 240 500 Z" fill="#fbf6ea"/>
  <path d="M240 430 Q470 360 700 430 L700 458 Q470 400 240 458 Z" fill="#efe2ca"/>
  <path d="M470 395 L470 470" stroke="#c9b593" stroke-width="5"/>
  <g stroke="#c9b593" stroke-width="4" opacity="0.75">
    <path d="M285 448 Q360 425 430 442"/><path d="M290 470 Q360 450 425 464"/>
    <path d="M510 442 Q585 425 655 446"/><path d="M512 466 Q585 450 652 468"/>
  </g>
  <g transform="translate(830 390)">
    <ellipse cx="0" cy="100" rx="92" ry="16" fill="#7c4a2e" opacity="0.25"/>
    <path d="M-56 10 Q-62 82 0 86 Q62 82 56 10 Z" fill="#2f7a5f"/>
    <path d="M-56 10 Q0 28 56 10 L52 -4 Q0 12 -52 -4 Z" fill="#3f8c6d"/>
    <path d="M56 26 Q98 30 92 58 Q86 82 54 76" fill="none" stroke="#2f7a5f" stroke-width="12" stroke-linecap="round"/>
    <g stroke="#fbf3e4" stroke-width="6" stroke-linecap="round" fill="none" opacity="0.8">
      <path d="M-22 -18 Q-34 -44 -18 -66"/><path d="M4 -22 Q-8 -50 8 -76"/><path d="M28 -18 Q18 -42 32 -62"/>
    </g>
  </g>
  <g transform="translate(1080 470)">
    <path d="M-46 0 Q-52 -110 0 -150 Q52 -110 46 0 Z" fill="#1f4d3d"/>
    <path d="M0 -150 Q-6 -220 18 -250" fill="none" stroke="#1f4d3d" stroke-width="9" stroke-linecap="round"/>
    <path d="M0 -150 Q-40 -210 -74 -214 Q-64 -168 0 -150 Z" fill="#2f7a5f"/>
    <path d="M0 -150 Q40 -206 78 -200 Q62 -160 0 -150 Z" fill="#3f8c6d"/>
    <rect x="-38" y="-4" width="76" height="30" rx="8" fill="#c96f43"/>
  </g>
  <g transform="translate(160 380)">
    <rect x="0" y="-110" width="18" height="150" rx="9" fill="#3a4a43"/>
    <path d="M9 -110 Q40 -170 120 -160 L160 -150 L152 -108 L110 -118 Q50 -122 28 -78 Z" fill="#c96f43"/>
    <circle cx="150" cy="-128" r="24" fill="url(#glow)"/>
    <circle cx="150" cy="-128" r="10" fill="#ffe2a6"/>
  </g>`,
      { bg: '#f3e6d1' }
    ),

  /* 清晨、远山、窗框与太阳 */
  'inline-morning': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#sky)"/>
  <circle cx="810" cy="250" r="150" fill="url(#glow)"/>
  <circle cx="810" cy="250" r="86" fill="#e9a45c"/>
  <circle cx="810" cy="250" r="86" fill="#f6c17d" opacity="0.6"/>
  <path d="M0 470 Q220 360 440 440 Q660 510 880 430 Q1050 370 1200 430 L1200 675 L0 675 Z" fill="#8fb3a0"/>
  <path d="M0 530 Q240 450 480 510 Q720 570 960 500 Q1090 462 1200 492 L1200 675 L0 675 Z" fill="#3f8c6d"/>
  <path d="M0 590 Q260 540 520 580 Q800 622 1200 560 L1200 675 L0 675 Z" fill="#1f4d3d"/>
  <g stroke="#1f4d3d" stroke-width="5" stroke-linecap="round" fill="none" opacity="0.7">
    <path d="M300 210 q18 -18 36 0 q18 -18 36 0"/><path d="M420 160 q14 -14 28 0 q14 -14 28 0"/>
    <path d="M580 190 q12 -12 24 0 q12 -12 24 0"/>
  </g>
  <g fill="#1f4d3d" opacity="0.85">
    <path d="M110 520 L150 430 L190 520 Z"/><path d="M160 530 L210 410 L260 530 Z"/><path d="M240 520 L280 440 L320 520 Z"/>
  </g>
  <rect x="40" y="30" width="1120" height="615" rx="10" fill="none" stroke="#b98a5a" stroke-width="14" opacity="0.5"/>
  <rect x="40" y="30" width="1120" height="615" rx="10" fill="none" stroke="#fbf3e4" stroke-width="5" opacity="0.55"/>`,
      { bg: '#f7ecd8' }
    ),

  /* 俯拍桌面：笔记本、钢笔、便签 */
  'inline-tools': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#1f4d3d"/>
  <g opacity="0.16" stroke="#f4ecdd" stroke-width="2">
    ${Array.from({ length: 11 }, (_, i) => `<line x1="${80 + i * 100}" y1="40" x2="${80 + i * 100}" y2="640"/>`).join('')}
    ${Array.from({ length: 7 }, (_, i) => `<line x1="40" y1="${60 + i * 100}" x2="1160" y2="${60 + i * 100}"/>`).join('')}
  </g>
  <g transform="translate(180 110) rotate(-4)">
    <rect x="0" y="0" width="470" height="470" rx="16" fill="#fbf6ea"/>
    <rect x="0" y="0" width="470" height="64" rx="16" fill="#c96f43"/>
    <rect x="0" y="40" width="470" height="24" fill="#c96f43"/>
    <text x="34" y="44" font-family="${FONT_SANS}" font-size="26" fill="#fbf6ea" letter-spacing="4">TODAY / 今日</text>
    <g fill="#8a8f86">
      <rect x="40" y="106" width="230" height="12" rx="6"/><rect x="40" y="146" width="360" height="12" rx="6"/>
      <rect x="40" y="186" width="300" height="12" rx="6"/><rect x="40" y="226" width="340" height="12" rx="6"/>
      <rect x="40" y="266" width="210" height="12" rx="6"/>
    </g>
    <g fill="#2f7a5f">
      <circle cx="52" cy="332" r="9"/><circle cx="52" cy="372" r="9"/><circle cx="52" cy="412" r="9"/>
    </g>
    <g fill="#4a5a52">
      <rect x="78" y="324" width="260" height="14" rx="7"/><rect x="78" y="364" width="200" height="14" rx="7"/><rect x="78" y="404" width="290" height="14" rx="7"/>
    </g>
    <rect x="360" y="330" width="58" height="58" rx="10" fill="none" stroke="#c96f43" stroke-width="5" transform="rotate(8 389 359)"/>
  </g>
  <g transform="translate(740 120) rotate(6)">
    <rect x="0" y="0" width="240" height="240" rx="14" fill="#e9c98f"/>
    <rect x="26" y="30" width="150" height="16" rx="8" fill="#b98a3c"/>
    <rect x="26" y="66" width="180" height="12" rx="6" fill="#c9a45f"/>
    <rect x="26" y="94" width="130" height="12" rx="6" fill="#c9a45f"/>
    <circle cx="190" cy="190" r="24" fill="#c96f43"/>
  </g>
  <g transform="translate(760 400) rotate(-7)">
    <rect x="0" y="0" width="210" height="210" rx="14" fill="#f2d9c4"/>
    <text x="30" y="64" font-family="${FONT_SERIF}" font-size="42" fill="#8a4a2c">慢一点</text>
    <text x="30" y="116" font-family="${FONT_SERIF}" font-size="42" fill="#8a4a2c">也没关系</text>
    <path d="M30 152 Q100 142 170 156" stroke="#c96f43" stroke-width="7" fill="none" stroke-linecap="round"/>
  </g>
  <g transform="translate(980 300) rotate(32)">
    <rect x="0" y="0" width="22" height="300" rx="11" fill="#f4ecdd"/>
    <rect x="0" y="0" width="22" height="70" rx="11" fill="#c96f43"/>
    <path d="M0 300 L11 340 L22 300 Z" fill="#3a4a43"/>
    <path d="M11 340 L11 356" stroke="#c96f43" stroke-width="8" stroke-linecap="round"/>
  </g>
  <g transform="translate(1060 120)" fill="#f4ecdd" opacity="0.9">
    <circle cx="0" cy="0" r="10"/><circle cx="0" cy="42" r="10"/><circle cx="0" cy="84" r="10"/>
  </g>`,
      { bg: '#1f4d3d' }
    ),

  /* 冬日城市散步 */
  'inline-walk': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#dusk)"/>
  <circle cx="240" cy="160" r="110" fill="#f7ecd8" opacity="0.7"/>
  <g fill="#7f938d">
    <rect x="80" y="300" width="120" height="300"/><rect x="220" y="230" width="90" height="370"/>
    <rect x="330" y="330" width="130" height="270"/><rect x="480" y="270" width="100" height="330"/>
    <rect x="600" y="350" width="150" height="250"/><rect x="770" y="250" width="110" height="350"/>
    <rect x="900" y="310" width="140" height="290"/><rect x="1060" y="240" width="90" height="360"/>
  </g>
  <g fill="#5f7670" opacity="0.8">
    <rect x="100" y="330" width="18" height="26"/><rect x="140" y="330" width="18" height="26"/><rect x="100" y="380" width="18" height="26"/><rect x="140" y="380" width="18" height="26"/>
    <rect x="245" y="270" width="16" height="24"/><rect x="280" y="270" width="16" height="24"/><rect x="245" y="320" width="16" height="24"/><rect x="280" y="320" width="16" height="24"/>
    <rect x="790" y="290" width="18" height="24"/><rect x="830" y="290" width="18" height="24"/><rect x="790" y="340" width="18" height="24"/><rect x="830" y="340" width="18" height="24"/>
    <rect x="930" y="350" width="18" height="24"/><rect x="970" y="350" width="18" height="24"/><rect x="1010" y="350" width="18" height="24"/>
  </g>
  <path d="M0 590 Q300 560 600 590 Q900 620 1200 580 L1200 675 L0 675 Z" fill="#f4efe4"/>
  <path d="M0 620 Q300 600 600 622 Q900 646 1200 612 L1200 675 L0 675 Z" fill="#e6ddcb"/>
  <g transform="translate(560 430)">
    <circle cx="0" cy="-150" r="26" fill="#22302b"/>
    <path d="M-34 -118 Q0 -140 34 -118 L46 30 Q0 52 -46 30 Z" fill="#c96f43"/>
    <path d="M-30 44 L-24 160" stroke="#22302b" stroke-width="18" stroke-linecap="round"/>
    <path d="M28 44 L42 160" stroke="#22302b" stroke-width="18" stroke-linecap="round"/>
    <path d="M-42 -60 Q-86 -20 -78 26" stroke="#22302b" stroke-width="16" stroke-linecap="round" fill="none"/>
    <path d="M42 -60 Q90 -30 96 20" stroke="#22302b" stroke-width="16" stroke-linecap="round" fill="none"/>
  </g>
  <g transform="translate(170 430)">
    <rect x="-8" y="-190" width="16" height="330" rx="6" fill="#22302b"/>
    <path d="M-8 -190 Q0 -240 8 -190" fill="#22302b"/>
    <circle cx="0" cy="-196" r="34" fill="url(#glow)"/>
    <circle cx="0" cy="-196" r="11" fill="#ffe2a6"/>
  </g>
  <g fill="#fbf6ea" opacity="0.9">
    ${Array.from({ length: 38 }, (_, i) => `<circle cx="${(i * 137 + 43) % 1180 + 10}" cy="${(i * 91 + 37) % 560 + 20}" r="${2 + (i % 4)}"/>`).join('')}
  </g>`,
      { bg: '#d8e0dc' }
    ),

  /* 陶土杯与热气 */
  'inline-cup': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#f1e2cc"/>
  <circle cx="600" cy="360" r="330" fill="#fbf3e4"/>
  <circle cx="600" cy="360" r="330" fill="none" stroke="#e3c9a8" stroke-width="3"/>
  <ellipse cx="610" cy="520" rx="250" ry="42" fill="#b98a5a" opacity="0.25"/>
  <ellipse cx="600" cy="490" rx="230" ry="40" fill="#e6d2b4"/>
  <ellipse cx="600" cy="480" rx="230" ry="36" fill="#fbf6ea"/>
  <path d="M420 320 Q400 480 600 494 Q800 480 780 320 Z" fill="#c96f43"/>
  <path d="M420 320 Q430 360 600 372 Q770 360 780 320 Z" fill="#d98a5c"/>
  <ellipse cx="600" cy="320" rx="180" ry="34" fill="#8a4a2c"/>
  <ellipse cx="600" cy="322" rx="160" ry="26" fill="#5a2f1b"/>
  <ellipse cx="560" cy="316" rx="70" ry="10" fill="#8a4a2c" opacity="0.7"/>
  <path d="M780 350 Q900 360 880 420 Q862 470 786 450" fill="none" stroke="#c96f43" stroke-width="34" stroke-linecap="round"/>
  <path d="M780 350 Q900 360 880 420 Q862 470 786 450" fill="none" stroke="#d98a5c" stroke-width="14" stroke-linecap="round" opacity="0.6"/>
  <g stroke="#fbf3e4" stroke-width="12" stroke-linecap="round" fill="none" opacity="0.9">
    <path d="M520 270 Q490 210 530 150"/><path d="M600 260 Q570 190 615 120"/><path d="M680 270 Q650 210 690 160"/>
  </g>
  <g transform="translate(150 130)">
    <path d="M0 40 Q30 0 70 30 Q100 -6 140 34" stroke="#8fb3a0" stroke-width="8" fill="none" stroke-linecap="round"/>
    <path d="M0 84 Q30 44 70 74 Q100 38 140 78" stroke="#8fb3a0" stroke-width="8" fill="none" stroke-linecap="round" opacity="0.6"/>
  </g>
  <g transform="translate(1010 480)">
    <path d="M0 0 Q40 -130 20 -210" stroke="#1f4d3d" stroke-width="10" fill="none" stroke-linecap="round"/>
    <path d="M20 -190 Q-50 -260 -110 -250 Q-90 -190 20 -190 Z" fill="#2f7a5f"/>
    <path d="M20 -190 Q90 -250 150 -236 Q120 -180 20 -190 Z" fill="#3f8c6d"/>
  </g>`,
      { bg: '#f1e2cc' }
    ),

  /* 信封、火漆印与远山 */
  'inline-letter': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#sky)"/>
  <circle cx="930" cy="170" r="130" fill="url(#glow)"/>
  <circle cx="930" cy="170" r="66" fill="#e9a45c"/>
  <path d="M0 520 Q260 430 520 500 Q800 570 1200 470 L1200 675 L0 675 Z" fill="#8fb3a0"/>
  <path d="M0 590 Q320 520 640 580 Q940 630 1200 560 L1200 675 L0 675 Z" fill="#2f7a5f"/>
  <g transform="translate(300 180) rotate(-5)">
    <rect x="0" y="0" width="560" height="360" rx="18" fill="#fbf6ea"/>
    <rect x="0" y="0" width="560" height="360" rx="18" fill="none" stroke="#e3c9a8" stroke-width="4"/>
    <path d="M0 18 L280 210 L560 18" fill="none" stroke="#d9b98c" stroke-width="8"/>
    <path d="M0 342 L210 190 M560 342 L350 190" stroke="#e3c9a8" stroke-width="6"/>
    <circle cx="280" cy="212" r="44" fill="#c96f43"/>
    <circle cx="280" cy="212" r="44" fill="none" stroke="#a8542f" stroke-width="6"/>
    <path d="M280 186 L290 206 L312 208 L296 223 L300 245 L280 234 L260 245 L264 223 L248 208 L270 206 Z" fill="#fbf6ea"/>
    <g fill="#8a8f86" opacity="0.8">
      <rect x="70" y="66" width="120" height="12" rx="6"/><rect x="70" y="92" width="86" height="12" rx="6"/>
    </g>
  </g>
  <g transform="translate(120 90)">
    <path d="M0 30 Q22 0 44 30" stroke="#b98a5a" stroke-width="6" fill="none" stroke-linecap="round"/>
    <path d="M58 30 Q80 0 102 30" stroke="#b98a5a" stroke-width="6" fill="none" stroke-linecap="round"/>
  </g>`,
      { bg: '#f7ecd8' }
    ),

  /* 字体排印：Aa + 基线网格 + 色板 */
  'inline-type': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#fbf6ea"/>
  <g stroke="#e6d9c2" stroke-width="2">
    ${Array.from({ length: 7 }, (_, i) => `<line x1="60" y1="${90 + i * 80}" x2="1140" y2="${90 + i * 80}"/>`).join('')}
  </g>
  <text x="130" y="470" font-family="${FONT_SERIF}" font-size="400" fill="#1f4d3d" font-weight="700">Aa</text>
  <text x="720" y="250" font-family="${FONT_SANS}" font-size="30" fill="#8a8f86" letter-spacing="10">SERIF / READING</text>
  <text x="720" y="330" font-family="${FONT_SERIF}" font-size="64" fill="#22302b">拾光阅读</text>
  <text x="720" y="400" font-family="${FONT_SERIF}" font-size="34" fill="#6b7a72">把世界，收进一个安静的角落。</text>
  <g transform="translate(720 470)">
    <rect x="0" y="0" width="86" height="86" rx="16" fill="#1f4d3d"/>
    <rect x="106" y="0" width="86" height="86" rx="16" fill="#2f7a5f"/>
    <rect x="212" y="0" width="86" height="86" rx="16" fill="#c96f43"/>
    <rect x="318" y="0" width="86" height="86" rx="16" fill="#d9a441"/>
    <rect x="424" y="0" width="86" height="86" rx="16" fill="#f4ecdd" stroke="#d8c9ae" stroke-width="3"/>
  </g>
  <g fill="#c96f43">
    <circle cx="90" cy="120" r="12"/>
  </g>`,
      { bg: '#fbf6ea' }
    ),

  /* 深色字体海报 */
  'inline-serif': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#night)"/>
  <circle cx="980" cy="130" r="220" fill="url(#glow)" opacity="0.3"/>
  <text x="100" y="380" font-family="${FONT_SERIF}" font-size="230" fill="#f4ecdd" font-weight="700">拾光</text>
  <text x="104" y="460" font-family="${FONT_SANS}" font-size="30" fill="#c9b593" letter-spacing="18">SHIGUANG · SLOW READING</text>
  <line x1="100" y1="500" x2="700" y2="500" stroke="#c96f43" stroke-width="5"/>
  <text x="100" y="560" font-family="${FONT_SERIF}" font-size="40" fill="#c96f43">把世界，收进一个安静的角落。</text>
  <g transform="translate(880 320)" fill="none" stroke="#8fb3a0" stroke-width="4" opacity="0.7">
    <rect x="0" y="0" width="180" height="240" rx="6"/>
    <line x1="24" y1="40" x2="156" y2="40"/><line x1="24" y1="70" x2="130" y2="70"/>
    <line x1="24" y1="100" x2="150" y2="100"/><line x1="24" y1="130" x2="110" y2="130"/>
    <line x1="24" y1="160" x2="140" y2="160"/>
  </g>`,
      { bg: '#14211c' }
    ),

  /* 留白：克制的几何构成 */
  'inline-space': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#f7f1e6"/>
  <circle cx="790" cy="300" r="190" fill="#c96f43"/>
  <circle cx="790" cy="300" r="190" fill="none" stroke="#a8542f" stroke-width="2"/>
  <rect x="150" y="150" width="150" height="150" rx="6" fill="#1f4d3d"/>
  <line x1="150" y1="410" x2="560" y2="410" stroke="#22302b" stroke-width="5"/>
  <line x1="150" y1="450" x2="440" y2="450" stroke="#22302b" stroke-width="5" opacity="0.45"/>
  <line x1="150" y1="490" x2="500" y2="490" stroke="#22302b" stroke-width="5" opacity="0.45"/>
  <circle cx="990" cy="500" r="34" fill="#2f7a5f"/>
  <text x="150" y="600" font-family="${FONT_SANS}" font-size="24" fill="#8a8f86" letter-spacing="10">WHITE SPACE IS NOT EMPTY</text>`,
      { bg: '#f7f1e6' }
    ),

  /* 森林绿层次 */
  'inline-forest': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#e9e2d2"/>
  <circle cx="900" cy="150" r="170" fill="url(#glow)" opacity="0.6"/>
  <path d="M0 420 Q240 340 480 410 Q720 480 960 400 Q1090 360 1200 390 L1200 675 L0 675 Z" fill="#c9d6c8"/>
  <path d="M0 490 Q280 420 560 480 Q840 540 1200 470 L1200 675 L0 675 Z" fill="#8fb3a0"/>
  <g fill="#2f7a5f">
    <path d="M120 560 L190 360 L260 560 Z"/><path d="M230 580 L320 320 L410 580 Z"/><path d="M380 570 L450 400 L520 570 Z"/>
    <path d="M700 580 L800 340 L900 580 Z"/><path d="M860 570 L940 380 L1020 570 Z"/><path d="M1010 590 L1090 370 L1170 590 Z"/>
  </g>
  <g fill="#1f4d3d">
    <path d="M40 640 L120 470 L200 640 Z"/><path d="M170 660 L280 420 L390 660 Z"/><path d="M540 660 L650 430 L760 660 Z"/>
    <path d="M760 660 L860 450 L960 660 Z"/><path d="M980 660 L1070 440 L1160 660 Z"/>
  </g>
  <g fill="#f7ecd8" opacity="0.6">
    <ellipse cx="420" cy="470" rx="180" ry="22"/><ellipse cx="840" cy="510" rx="220" ry="24"/>
  </g>`,
      { bg: '#e9e2d2' }
    ),

  /* 微交互：弧线与节奏 */
  'inline-motion': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#night)"/>
  <g fill="none" stroke="#c96f43" stroke-width="6" opacity="0.9">
    <path d="M120 560 Q420 120 1080 200"/>
  </g>
  <g fill="none" stroke="#d9a441" stroke-width="3" opacity="0.7" stroke-dasharray="4 16">
    <path d="M120 560 Q420 120 1080 200"/>
  </g>
  <g fill="none" stroke="#8fb3a0" stroke-width="3" opacity="0.5">
    <circle cx="600" cy="360" r="120"/><circle cx="600" cy="360" r="190"/><circle cx="600" cy="360" r="260"/>
  </g>
  <circle cx="120" cy="560" r="16" fill="#f4ecdd"/>
  <circle cx="1080" cy="200" r="22" fill="#f4ecdd"/>
  <circle cx="600" cy="360" r="34" fill="#2f7a5f"/>
  <circle cx="600" cy="360" r="12" fill="#f4ecdd"/>
  <text x="100" y="110" font-family="${FONT_SANS}" font-size="28" fill="#c9b593" letter-spacing="8">140ms · EASE-OUT</text>
  <text x="100" y="620" font-family="${FONT_SERIF}" font-size="38" fill="#f4ecdd">恰到好处的礼貌</text>`,
      { bg: '#14211c' }
    ),

  /* 书架与台灯 */
  'inline-books': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#1f4d3d"/>
  <circle cx="930" cy="190" r="250" fill="url(#glow)" opacity="0.5"/>
  <rect x="0" y="520" width="1200" height="155" fill="#163a2e"/>
  <g transform="translate(170 430)">
    <rect x="0" y="0" width="320" height="62" rx="8" fill="#c96f43"/>
    <rect x="26" y="-56" width="290" height="56" rx="8" fill="#f4ecdd"/>
    <rect x="48" y="-112" width="250" height="56" rx="8" fill="#d9a441"/>
    <rect x="20" y="-166" width="270" height="54" rx="8" fill="#8fb3a0"/>
    <rect x="60" y="-214" width="210" height="48" rx="8" fill="#e9c98f"/>
    <g fill="#fbf6ea" opacity="0.85">
      <rect x="40" y="20" width="120" height="10" rx="5"/><rect x="30" y="-42" width="100" height="10" rx="5"/>
      <rect x="70" y="-98" width="110" height="10" rx="5"/><rect x="44" y="-152" width="90" height="10" rx="5"/>
    </g>
    <path d="M250 -214 L250 -260 L278 -260 L278 -214" fill="#c96f43"/>
  </g>
  <g transform="translate(820 400)">
    <rect x="0" y="60" width="210" height="16" rx="8" fill="#163a2e"/>
    <path d="M30 60 L30 0" stroke="#c9b593" stroke-width="10" stroke-linecap="round"/>
    <path d="M0 0 Q30 -80 100 -80 L120 -80 L104 -28 Q60 -30 40 4 Z" fill="#c96f43"/>
    <circle cx="112" cy="-42" r="26" fill="url(#glow)"/>
    <circle cx="112" cy="-42" r="9" fill="#ffe2a6"/>
  </g>
  <g transform="translate(1020 430)" fill="#f4ecdd" opacity="0.8">
    <circle cx="0" cy="0" r="8"/><circle cx="0" cy="34" r="8"/><circle cx="0" cy="68" r="8"/>
  </g>`,
      { bg: '#1f4d3d' }
    ),

  /* 雨窗与暖灯 */
  'inline-rain': () =>
    svg(
      `
  <rect width="1200" height="675" fill="url(#rain)"/>
  <rect x="90" y="50" width="1020" height="575" rx="12" fill="#40525e"/>
  <rect x="90" y="50" width="1020" height="575" rx="12" fill="none" stroke="#2a3841" stroke-width="16"/>
  <line x1="600" y1="50" x2="600" y2="625" stroke="#2a3841" stroke-width="14"/>
  <line x1="90" y1="338" x2="1110" y2="338" stroke="#2a3841" stroke-width="14"/>
  <circle cx="850" cy="190" r="130" fill="url(#glow)" opacity="0.8"/>
  <g fill="#c9b593" opacity="0.5">
    <rect x="140" y="430" width="180" height="200"/><rect x="700" y="460" width="140" height="170"/>
    <rect x="900" y="420" width="160" height="210"/>
  </g>
  <g fill="#f4ecdd" opacity="0.85">
    ${Array.from({ length: 46 }, (_, i) => `<circle cx="${(i * 173 + 61) % 960 + 120}" cy="${(i * 97 + 29) % 520 + 80}" r="${2 + (i % 5)}" opacity="${0.3 + (i % 4) * 0.15}"/>`).join('')}
  </g>
  <g stroke="#d8e0dc" stroke-width="4" stroke-linecap="round" opacity="0.5">
    ${Array.from({ length: 14 }, (_, i) => `<line x1="${(i * 211 + 140) % 1000 + 120}" y1="${(i * 67 + 90) % 500 + 70}" x2="${(i * 211 + 140) % 1000 + 112}" y2="${(i * 67 + 90) % 500 + 120}"/>`).join('')}
  </g>
  <g transform="translate(960 520)">
    <rect x="-60" y="0" width="120" height="14" rx="7" fill="#c96f43"/>
    <path d="M-40 -66 Q-44 -10 0 -6 Q44 -10 40 -66 Z" fill="#f4ecdd"/>
    <path d="M40 -50 Q74 -46 68 -26 Q64 -12 40 -16" fill="none" stroke="#f4ecdd" stroke-width="10" stroke-linecap="round"/>
    <g stroke="#f4ecdd" stroke-width="5" fill="none" stroke-linecap="round" opacity="0.8">
      <path d="M-18 -84 Q-26 -104 -14 -120"/><path d="M8 -86 Q0 -108 12 -126"/>
    </g>
  </g>`,
      { bg: '#5f7180' }
    ),

  /* 实验室：方格纸、烧瓶与节点 */
  'inline-lab': () =>
    svg(
      `
  <rect width="1200" height="675" fill="#f7f1e6"/>
  <g stroke="#d8e0dc" stroke-width="2">
    ${Array.from({ length: 17 }, (_, i) => `<line x1="${40 + i * 70}" y1="30" x2="${40 + i * 70}" y2="645"/>`).join('')}
    ${Array.from({ length: 9 }, (_, i) => `<line x1="30" y1="${40 + i * 70}" x2="1170" y2="${40 + i * 70}"/>`).join('')}
  </g>
  <g transform="translate(250 150)">
    <path d="M70 0 L70 120 L0 330 Q-14 380 40 380 L240 380 Q294 380 280 330 L210 120 L210 0 Z" fill="#fbf6ea" stroke="#1f4d3d" stroke-width="10"/>
    <path d="M22 280 Q60 250 110 275 Q160 300 210 268 Q250 246 278 270 L262 330 Q250 360 220 360 L60 360 Q30 360 26 330 Z" fill="#2f7a5f"/>
    <g fill="#8fb3a0"><circle cx="100" cy="310" r="10"/><circle cx="150" cy="290" r="7"/><circle cx="190" cy="322" r="9"/></g>
    <rect x="62" y="-16" width="156" height="26" rx="10" fill="#c96f43"/>
    <g fill="none" stroke="#2f7a5f" stroke-width="6" stroke-linecap="round">
      <path d="M330 100 Q390 40 470 80"/><path d="M330 180 Q420 140 520 190"/>
    </g>
    <circle cx="480" cy="82" r="12" fill="#c96f43"/><circle cx="528" cy="194" r="12" fill="#d9a441"/>
  </g>
  <g transform="translate(760 200)">
    <rect x="0" y="0" width="300" height="300" rx="18" fill="#1f4d3d"/>
    <text x="34" y="74" font-family="${FONT_SERIF}" font-size="60" fill="#f4ecdd">LAB</text>
    <text x="36" y="118" font-family="${FONT_SANS}" font-size="20" fill="#8fb3a0" letter-spacing="6">SHIGUANG</text>
    <g stroke="#8fb3a0" stroke-width="4" opacity="0.8">
      <line x1="36" y1="160" x2="264" y2="160"/><line x1="36" y1="196" x2="200" y2="196"/><line x1="36" y1="232" x2="236" y2="232"/>
    </g>
    <circle cx="238" cy="238" r="24" fill="#c96f43"/>
    <path d="M230 238 L236 244 L248 230" stroke="#fbf6ea" stroke-width="5" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  </g>`,
      { bg: '#f7f1e6' }
    ),
};

/** 订阅源图标（128×128，圆角方形）。 */
const LOGOS = {
  'logo-weekly': `
  <rect width="128" height="128" rx="30" fill="#1f4d3d"/>
  <circle cx="92" cy="36" r="16" fill="#d9a441"/>
  <path d="M26 54 Q50 42 64 54 L64 98 Q50 88 26 98 Z" fill="#f4ecdd"/>
  <path d="M102 54 Q78 42 64 54 L64 98 Q78 88 102 98 Z" fill="#f4ecdd"/>
  <path d="M64 54 L64 98" stroke="#1f4d3d" stroke-width="4"/>
  <g stroke="#1f4d3d" stroke-width="3" opacity="0.5"><path d="M36 64 Q48 58 56 64"/><path d="M36 76 Q48 70 56 76"/><path d="M72 64 Q84 58 92 64"/><path d="M72 76 Q84 70 92 76"/></g>`,
  'logo-design': `
  <rect width="128" height="128" rx="30" fill="#c96f43"/>
  <text x="18" y="86" font-family="${FONT_SERIF}" font-size="68" fill="#fbf6ea" font-weight="700">Aa</text>
  <rect x="20" y="100" width="88" height="5" rx="2.5" fill="#fbf6ea" opacity="0.7"/>`,
  'logo-notes': `
  <rect width="128" height="128" rx="30" fill="#2f7a5f"/>
  <rect x="28" y="80" width="72" height="16" rx="5" fill="#f4ecdd"/>
  <rect x="34" y="62" width="64" height="16" rx="5" fill="#d9a441"/>
  <rect x="30" y="44" width="68" height="16" rx="5" fill="#e9c98f"/>
  <path d="M74 44 L74 26 L88 26 L88 44" fill="#c96f43"/>
  <circle cx="64" cy="34" r="9" fill="#fbf6ea"/>`,
  'logo-letters': `
  <rect width="128" height="128" rx="30" fill="#d9a441"/>
  <rect x="24" y="38" width="80" height="56" rx="8" fill="#fbf6ea"/>
  <path d="M24 44 L64 74 L104 44" fill="none" stroke="#b98a3c" stroke-width="5"/>
  <circle cx="64" cy="76" r="13" fill="#c96f43"/>
  <path d="M64 68 L67 74 L73 75 L68 80 L69 86 L64 83 L59 86 L60 80 L55 75 L61 74 Z" fill="#fbf6ea"/>`,
  'logo-lab': `
  <rect width="128" height="128" rx="30" fill="#22302b"/>
  <path d="M54 26 L54 58 L34 96 Q30 106 42 106 L86 106 Q98 106 94 96 L74 58 L74 26 Z" fill="#f4ecdd" stroke="#f4ecdd" stroke-width="4"/>
  <path d="M40 86 Q52 78 64 84 Q76 90 88 82 L84 98 Q82 102 78 102 L50 102 Q46 102 44 98 Z" fill="#2f7a5f"/>
  <rect x="50" y="20" width="28" height="8" rx="4" fill="#c96f43"/>
  <circle cx="56" cy="74" r="4" fill="#d9a441"/><circle cx="70" cy="68" r="3" fill="#d9a441"/>`,
};

/** 封面别名：订阅源频道图复用已有场景。 */
const COVER_ALIAS = {
  'cover-weekly': 'inline-morning',
  'cover-design': 'inline-type',
  'cover-notes': 'inline-books',
  'cover-letters': 'inline-letter',
  'cover-lab': 'inline-lab',
};

const NAMES = new Set([
  ...Object.keys(ART),
  ...Object.keys(LOGOS),
  ...Object.keys(COVER_ALIAS),
]);

export const MEDIA_NAMES = [...NAMES];

/**
 * 返回指定名称的 SVG 文本；未知名称返回 null。
 * @param {string} name 不带 .svg 后缀
 * @returns {string|null}
 */
export function mediaSvg(name) {
  if (LOGOS[name]) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" role="img">${LOGOS[name]}</svg>`;
  }
  const key = COVER_ALIAS[name] || name;
  if (ART[key]) return ART[key]();
  return null;
}
