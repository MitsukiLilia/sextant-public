// 全部是手写 SVG，不用 emoji。线条图标走 currentColor，app 图标的前景/底色走 CSS 变量（见 ui/shell.css）。
const S = (body, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${body}</svg>`;

export const ICON_BACK = S('<path d="M15 5l-7 7 7 7"/>');
export const ICON_CLOSE = S('<path d="M6 6l12 12M18 6L6 18"/>');
export const ICON_PLUS = S('<path d="M12 5v14M5 12h14"/>');
export const ICON_SEND = S('<path d="M4 12l16-8-6 16-3-7z"/>');
export const ICON_COPY = S('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 012-2h9"/>');
export const ICON_CHECK = S('<path d="M5 12.5l4.5 4.5L19 7.5"/>');
export const ICON_EDIT = S('<path d="M4 20l1-4L16.5 4.5a2 2 0 012.8 0l.2.2a2 2 0 010 2.8L8 19z"/><path d="M14 7l3 3"/>');
export const ICON_TRASH = S('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6"/>');
export const ICON_REGEN = S('<path d="M20 11a8 8 0 10-2.3 5.7"/><path d="M20 4v7h-7"/>');
export const ICON_PIN = S('<path d="M9 4h6l-1 6 3 3v2H7v-2l3-3z"/><path d="M12 15v5"/>');
export const ICON_EXPORT = S('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>');
export const ICON_MORE = S('<circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/>');
export const ICON_UP = S('<path d="M6 14l6-6 6 6"/>');
export const ICON_DOWN = S('<path d="M6 10l6 6 6-6"/>');
export const ICON_CHEVRON = S('<path d="M9 5l7 7-7 7"/>');
export const ICON_ALERT = S('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17.5v.1"/>');
export const ICON_COMPASS = S('<circle cx="12" cy="12" r="9"/><path d="M15.6 8.4l-2 5.2-5.2 2 2-5.2z"/>');

// 状态栏：信号、Wi-Fi、电池。纯装饰。
export const ICON_SIGNAL = '<svg viewBox="0 0 20 14" fill="currentColor" aria-hidden="true"><rect x="0" y="9" width="3.4" height="5" rx="1"/><rect x="5.5" y="6" width="3.4" height="8" rx="1"/><rect x="11" y="3" width="3.4" height="11" rx="1"/><rect x="16.5" y="0" width="3.4" height="14" rx="1"/></svg>';
export const ICON_WIFI = '<svg viewBox="0 0 20 14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M1.5 5a12 12 0 0117 0"/><path d="M4.6 8.3a7.6 7.6 0 0110.8 0"/><circle cx="10" cy="12" r="1.2" fill="currentColor" stroke="none"/></svg>';
export const ICON_BATTERY = '<svg viewBox="0 0 28 14" fill="none" aria-hidden="true"><rect x="1" y="1" width="23" height="12" rx="3.4" stroke="currentColor" stroke-width="2"/><rect x="3.6" y="3.6" width="14" height="6.8" rx="1.6" fill="currentColor"/><rect x="25.2" y="4.6" width="2" height="4.8" rx="1" fill="currentColor"/></svg>';

// 夹子：灰色固定色走变量 --pd-clip。
export const ICON_CLIP = '<svg viewBox="0 0 48 44" aria-hidden="true"><circle cx="24" cy="12" r="9" fill="none" stroke="var(--pd-clip-ring)" stroke-width="5"/><circle cx="24" cy="12" r="2.6" fill="var(--pd-clip-ring)"/><rect x="2" y="20" width="44" height="22" rx="4" fill="var(--pd-clip)"/></svg>';

// 浮动按钮上的图标（白色线条，放在 Shadow DOM 外，所以颜色在 style.css 里设）。
export const ICON_FAB = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5c-5 0-9 3.2-9 7.2 0 2.1 1.2 4 3 5.3L5.5 20l4-2.2c.8.2 1.6.3 2.5.3 5 0 9-3.2 9-7.2S17 3.5 12 3.5z" fill="#fff"/><circle cx="8.2" cy="10.8" r="1.1" class="fab-hole"/><circle cx="12" cy="10.8" r="1.1" class="fab-hole"/><circle cx="15.8" cy="10.8" r="1.1" class="fab-hole"/></svg>';

// 印章式 app 图标：.fg 是白色图案，.bg 是图案里镂出的底色（跟随图标底色变量），.accent 是图钉等强调色。
const A = body => `<svg viewBox="0 0 64 64" aria-hidden="true">${body}</svg>`;
export const ICON_APP_CHAT = A('<path class="fg" d="M32 13c-12.4 0-22 7.6-22 17.2 0 5.2 2.9 9.8 7.5 12.8L15 53l11.2-6.2c1.9.4 3.8.6 5.8.6 12.4 0 22-7.6 22-17.2S44.400 13 32 13z"/><circle class="bg" cx="22.500" cy="30.500" r="2.700"/><circle class="bg" cx="32" cy="30.500" r="2.700"/><circle class="bg" cx="41.500" cy="30.500" r="2.700"/>');
export const ICON_APP_THEATER = A('<path class="fg" d="M7 15.500c8.500-2.300 16.500-1.300 23 2.800v31c-6.500-4-14.500-5-23-2.800z"/><path class="fg" d="M57 15.500c-8.500-2.300-16.500-1.300-23 2.800v31c6.500-4 14.500-5 23-2.800z"/><path class="bg" d="M45.500 23.500l2.100 4.400 4.800.6-3.500 3.300.9 4.800-4.300-2.400-4.300 2.400.9-4.800-3.500-3.300 4.800-.6z"/>');
export const ICON_APP_NEXT = A('<rect class="fg" x="29" y="10" width="6" height="46" rx="2"/><rect class="fg" x="21" y="52" width="22" height="5" rx="2.500"/><path class="fg" d="M12 17h30l8 7.500-8 7.500H12z"/>');
export const ICON_APP_NOTES = A('<rect class="fg" x="13" y="16" width="38" height="40" rx="4"/><rect class="bg" x="20" y="32" width="24" height="3.200" rx="1.600"/><rect class="bg" x="20" y="40" width="24" height="3.200" rx="1.600"/><rect class="bg" x="20" y="48" width="14" height="3.200" rx="1.600"/><circle class="accent" cx="42" cy="15" r="7.500"/><path class="accent" d="M38.500 19.500h7L42 31z"/>');
// 航线：罗盘。白色表盘，指针一半镂空成底色、一半用强调色。
export const ICON_APP_ROUTE = A('<circle class="fg" cx="32" cy="32" r="22"/><path class="bg" d="M27.800 27.800L45 19 36.200 36.200z"/><path class="accent" d="M27.800 27.800L19 45 36.200 36.200z"/><circle class="fg" cx="32" cy="32" r="2.800"/>');
