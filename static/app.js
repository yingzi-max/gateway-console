const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { captchaId: '', eventPage: 1, eventTotal: 0, orderPage: 1, orderTotal: 0, projects: [], domains: [], catalog: [], settings: {}, clients: [] };
const CLIENT_TYPES = ['bot', 'ios', 'android', 'desktop', 'unknown', 'ua_rotation'];
/* 进入时分流只作用于真人客户端；爬虫走下方「爬虫专用跳转」，不在此列表 */
const CLIENT_SPLIT_TYPES = ['ios', 'android', 'desktop', 'unknown'];
const CLIENT_LABELS = { bot: '爬虫/自动化', ios: 'iOS 设备', android: 'Android 设备', desktop: '电脑端', unknown: '未知客户端', ua_rotation: 'UA轮换爬虫' };
/* 拦截原因中文化：数据中心访问日志的 reason 列按此表翻译，未收录的显示原文 */
const EVENT_REASON_LABELS = {
  blacklist: '黑名单', rate_limit: '频率超限', auto_ban: '自动小黑屋',
  ua_rotation: 'UA轮换', ua_fake: '伪造UA', bot: '爬虫特征',
  desktop: '电脑端拦截', ios: 'iOS拦截', android: 'Android拦截',
  browser_lang: '语言不符', browser_tz: '时区不符',
  country_not_allowed: '国家不在白名单', country_blocked: '国家黑名单',
  'network:proxy': '代理IP', 'network:vpn': 'VPN', 'network:anonymous': '匿名网络',
  'network:relay': '中继IP', 'network:cloud': '机房IP',
  'threat:threat': '威胁情报', 'threat:abuser': '滥用者', 'threat:attacker': '攻击者',
  'threat:bogon': '保留地址', 'threat:tor': 'Tor网络',
  ipregistry_unavailable: 'IP情报不可用', flow: '流程门禁',
  ua_missing: '无UA', ua_mobile_generic: '泛移动UA', ua_unrecognized: '无法识别UA',
};
const reasonText = (r) => String(r || '').split(',').map((x) => {
  const t = x.trim();
  if (!t) return '';
  if (EVENT_REASON_LABELS[t]) return EVENT_REASON_LABELS[t];
  const m = t.match(/^ua_bot:(.*)$/);
  if (m) return `爬虫特征(${m[1]})`;
  return t;
}).filter(Boolean).join('、');
const CLIENT_PRESETS = [
  { label: 'iPhone', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  { label: 'Android', ua: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' },
  { label: '电脑端', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' },
  { label: 'Googlebot', ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
  { label: 'curl', ua: 'curl/8.4.0' },
  { label: 'Headless', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0 Safari/537.36' }
];
const COUNTRY_CODES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
// 浏览器语言（ISO 639-1 精选）与 IANA 时区数据源（环境拦截下拉用）
const LANG_CODES = ["af", "sq", "am", "ar", "hy", "az", "eu", "be", "bn", "bs", "bg", "ca", "zh", "co", "hr", "cs", "da", "nl", "en", "eo", "et", "fi", "fr", "gl", "ka", "de", "el", "gu", "ha", "he", "hi", "hu", "is", "id", "ga", "it", "ja", "kn", "kk", "km", "ky", "ku", "lo", "lv", "lt", "mk", "ms", "ml", "mt", "mr", "mn", "ne", "no", "nb", "nn", "or", "fa", "pl", "pt", "pa", "ro", "ru", "sr", "si", "sk", "sl", "so", "es", "sw", "sv", "ta", "te", "th", "tr", "tk", "ug", "uk", "ur", "uz", "vi", "cy", "yi", "yo", "zu"];
let languageNames = null;
try { languageNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['zh-CN'], { type: 'language' }) : null; } catch (e) {}
function envLanguageName(code) {
  try { return (languageNames && languageNames.of(code)) || code; } catch (e) { return code; }
}
const TZ_FALLBACK = ('Africa/Cairo Africa/Johannesburg Africa/Lagos America/Anchorage America/Argentina/Buenos_Aires '
  + 'America/Bogota America/Chicago America/Denver America/Halifax America/Lima America/Los_Angeles America/Mexico_City '
  + 'America/New_York America/Phoenix America/Sao_Paulo America/Toronto America/Vancouver Asia/Almaty Asia/Amman '
  + 'Asia/Baghdad Asia/Baku Asia/Bangkok Asia/Beirut Asia/Chongqing Asia/Colombo Asia/Dhaka Asia/Dubai Asia/Ho_Chi_Minh '
  + 'Asia/Hong_Kong Asia/Jakarta Asia/Jerusalem Asia/Kabul Asia/Karachi Asia/Kathmandu Asia/Kolkata Asia/Kuala_Lumpur '
  + 'Asia/Kuwait Asia/Macau Asia/Manila Asia/Muscat Asia/Novosibirsk Asia/Phnom_Penh Asia/Pyongyang Asia/Qatar '
  + 'Asia/Riyadh Asia/Seoul Asia/Shanghai Asia/Singapore Asia/Taipei Asia/Tashkent Asia/Tbilisi Asia/Tehran Asia/Tokyo '
  + 'Asia/Ulaanbaatar Asia/Vladivostok Asia/Yangon Atlantic/Azores Australia/Adelaide Australia/Brisbane '
  + 'Australia/Melbourne Australia/Perth Australia/Sydney Europe/Amsterdam Europe/Athens Europe/Belgrade Europe/Berlin '
  + 'Europe/Brussels Europe/Bucharest Europe/Budapest Europe/Copenhagen Europe/Dublin Europe/Helsinki Europe/Istanbul '
  + 'Europe/Kiev Europe/Lisbon Europe/London Europe/Madrid Europe/Moscow Europe/Oslo Europe/Paris Europe/Prague '
  + 'Europe/Rome Europe/Stockholm Europe/Vienna Europe/Warsaw Europe/Zurich Pacific/Auckland Pacific/Fiji Pacific/Guam '
  + 'Pacific/Honolulu').split(' ');
const TZ_LIST = (typeof Intl.supportedValuesOf === 'function'
  ? (() => { try { return Intl.supportedValuesOf('timeZone'); } catch (e) { return TZ_FALLBACK; } })()
  : TZ_FALLBACK);
function envTzLabel(tz) {
  const city = tz.split('/').pop().replace(/_/g, ' ');
  const area = tz.includes('/') ? tz.split('/')[0] : '';
  return area ? city + '（' + area + '）' : city;
}
const countryNames = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['zh-CN'], { type: 'region' }) : null;

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }, ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { if (response.status === 401 && !path.includes('/auth/login')) showLogin(); throw new Error(data.error || `请求失败 (${response.status})`); }
  return data;
}
let toastTimer;
function toast(message, error = false) { const el = $('#toast'); el.textContent = message; el.className = `toast show${error ? ' error' : ''}`; clearTimeout(toastTimer); toastTimer = setTimeout(() => el.className = 'toast', 2800); }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>'"]/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":'&#39;', '"':'&quot;' }[ch])); }

function parseCountryCodes(value) {
  return [...new Set(String(value || '').toUpperCase().split(/[\s,]+/).filter(code => COUNTRY_CODES.includes(code)))];
}
function countryName(code) {
  try { return countryNames?.of(code) || code; } catch (_) { return code; }
}
function closeCountrySelect(root) {
  root.classList.remove('open'); $('.country-menu', root).classList.add('hidden'); $('.country-control', root).setAttribute('aria-expanded', 'false');
}
function openCountrySelect(root) {
  $$('[data-country-select].open').forEach(item => { if (item !== root) closeCountrySelect(item); });
  root.classList.add('open'); $('.country-menu', root).classList.remove('hidden'); $('.country-control', root).setAttribute('aria-expanded', 'true'); $('.country-search', root).focus();
}
function renderCountrySelect(root) {
  const input = $('input[type="hidden"]', root); const selected = parseCountryCodes(input.value); input.value = selected.join(',');
  const chips = $('.country-chips', root);
  chips.innerHTML = selected.length ? selected.map(code => `<button type="button" class="country-chip" data-country-code="${code}" title="移除 ${escapeHtml(countryName(code))}">${code}<span>×</span></button>`).join('') : `<span class="country-placeholder">${input.name === 'country_whitelist' ? '选择允许访问的国家' : '选择需要拦截的国家'}</span>`;
  const query = $('.country-search', root).value.trim().toLocaleLowerCase('zh-CN');
  const filtered = COUNTRY_CODES.filter(code => `${code} ${countryName(code)}`.toLocaleLowerCase('zh-CN').includes(query));
  $('.country-options', root).innerHTML = filtered.length ? filtered.map(code => `<button type="button" class="country-option${selected.includes(code) ? ' selected' : ''}" data-country-option="${code}" role="option" aria-selected="${selected.includes(code)}"><span><b>${code}</b><small>${escapeHtml(countryName(code))}</small></span><i>${selected.includes(code) ? '✓' : ''}</i></button>`).join('') : '<p class="country-empty">没有匹配的国家</p>';
}
function initEnvPicker(root) {
  const kind = root.dataset.envSelect;
  const items = kind === 'lang'
    ? LANG_CODES.map(code => ({ code, label: code.toUpperCase() + ' · ' + envLanguageName(code) }))
    : TZ_LIST.map(tz => ({ code: tz, label: tz }));
  const input = root.querySelector('input[type="hidden"]');
  const render = () => {
    const selected = String(input.value || '').split(/[\s,]+/).filter(Boolean);
    input.value = selected.join(',');
    const chips = root.querySelector('.country-chips');
    chips.innerHTML = selected.length
      ? selected.map(v => '<button type="button" class="country-chip" data-env-code="' + escapeHtml(v) + '" title="移除 ' + escapeHtml(v) + '">' + escapeHtml(v) + '<span>×</span></button>').join('')
      : '<span class="country-placeholder">' + (kind === 'lang' ? '选择放行的浏览器语言' : '选择放行的浏览器时区') + '</span>';
    const query = (root.querySelector('.country-search').value || '').trim().toLowerCase();
    const options = items.filter(it => it.code.toLowerCase().includes(query) || it.label.toLowerCase().includes(query));
    root.querySelector('.country-options').innerHTML = options.length
      ? options.map(it => '<button type="button" class="country-option' + (selected.includes(it.code) ? ' selected' : '') + '" data-env-option="' + escapeHtml(it.code) + '" role="option" aria-selected="' + selected.includes(it.code) + '"><span><b>' + escapeHtml(kind === 'lang' ? it.code : envTzLabel(it.code)) + '</b><small>' + escapeHtml(it.label) + '</small></span><i>' + (selected.includes(it.code) ? '✓' : '') + '</i></button>').join('')
      : '<p class="country-empty">没有匹配的选项</p>';
  };
  const control = root.querySelector('.country-control');
  root._envClose = () => {
    root.classList.remove('open');
    root.querySelector('.country-menu').classList.add('hidden');
    control.setAttribute('aria-expanded', 'false');
  };
  control.addEventListener('click', event => {
    const chip = event.target.closest('[data-env-code]');
    if (chip) {
      const cur = String(input.value || '').split(/[\s,]+/).filter(Boolean).filter(v => v !== chip.dataset.envCode);
      input.value = cur.join(','); render(); return;
    }
    const opening = !root.classList.contains('open');
    if (opening) {
      $$('[data-env-select].open').forEach(other => { if (other !== root && other._envClose) other._envClose(); });
    }
    root.classList.toggle('open');
    root.querySelector('.country-menu').classList.toggle('hidden');
    control.setAttribute('aria-expanded', root.classList.contains('open'));
    if (root.classList.contains('open')) { render(); root.querySelector('.country-search').focus(); }
  });
  control.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); control.click(); }
    if (event.key === 'Escape') { root._envClose(); }
  });
  root.querySelector('.country-search').addEventListener('input', render);
  root.querySelector('.country-options').addEventListener('click', event => {
    const option = event.target.closest('[data-env-option]');
    if (!option) return;
    const code = option.dataset.envOption;
    const cur = String(input.value || '').split(/[\s,]+/).filter(Boolean);
    const at = cur.indexOf(code);
    if (at > -1) cur.splice(at, 1); else cur.push(code);
    input.value = cur.join(','); render();
  });
  if (!window.__envCloseBound) {
    window.__envCloseBound = true;
    document.addEventListener('click', event => {
      if (!event.target.closest('[data-env-select]')) {
        $$('[data-env-select].open').forEach(r => { if (r._envClose) r._envClose(); });
      }
    });
  }
  render();
  root._envRender = render;
}
function refreshEnvPickers() {
  $$('[data-env-select]').forEach(root => { if (root._envRender) root._envRender(); });
}
function setEnvSelectValue(form, name, value) {
  const input = form.elements[name];
  if (!input) return;
  input.value = (Array.isArray(value) ? value : String(value || '').split(/[\s,]+/)).filter(Boolean).join(',');
  refreshEnvPickers();
}
function setCountrySelectValue(form, name, value) {
  const input = form.elements[name]; input.value = parseCountryCodes(value).join(','); renderCountrySelect(input.closest('[data-country-select]'));
}
function initCountrySelect(root) {
  renderCountrySelect(root);
  $('.country-control', root).addEventListener('click', event => {
    const chip = event.target.closest('[data-country-code]');
    if (chip) {
      const input = $('input[type="hidden"]', root); input.value = parseCountryCodes(input.value).filter(code => code !== chip.dataset.countryCode).join(','); renderCountrySelect(root); return;
    }
    root.classList.contains('open') ? closeCountrySelect(root) : openCountrySelect(root);
  });
  $('.country-control', root).addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openCountrySelect(root); }
    if (event.key === 'Escape') closeCountrySelect(root);
  });
  $('.country-search', root).addEventListener('input', () => renderCountrySelect(root));
  $('.country-options', root).addEventListener('click', event => {
    const option = event.target.closest('[data-country-option]'); if (!option) return;
    const input = $('input[type="hidden"]', root); const selected = parseCountryCodes(input.value); const code = option.dataset.countryOption;
    input.value = (selected.includes(code) ? selected.filter(item => item !== code) : [...selected, code]).join(','); renderCountrySelect(root); $('.country-search', root).focus();
  });
}

async function loadCaptcha() { try { const data = await api('/api/auth/captcha'); state.captchaId = data.id; $('#captchaQuestion').textContent = data.question; } catch (_) { $('#captchaQuestion').textContent = '重新加载'; } }
function showLogin() { $('#appView').classList.add('hidden'); $('#loginView').classList.remove('hidden'); loadCaptcha(); }
function showApp(user) { $('#loginView').classList.add('hidden'); $('#appView').classList.remove('hidden'); $('#currentUser').textContent = user || 'admin'; navigate('dashboard'); }

const pageLabels = { dashboard: ['概览 / 仪表板', '仪表板'], data: ['数据 / 数据中心', '数据中心'], blacklist: ['数据 / 黑名单中心', '黑名单中心'], frontend: ['管理 / 前台配置', '前台配置'], settings: ['管理 / 系统设置', '系统设置'] };
function navigate(page) {
  $$('[data-page-view]').forEach(el => el.classList.toggle('active', el.dataset.pageView === page));
  $$('[data-page]').forEach(el => el.classList.toggle('active', el.dataset.page === page));
  [$('#breadcrumb').textContent, $('#pageTitle').textContent] = pageLabels[page];
  $('.sidebar').classList.remove('open'); $('#mobileBackdrop').classList.remove('show');
  if (page === 'dashboard') loadDashboard();
  if (page === 'data') { loadOrders(); loadEvents(); }
  if (page === 'blacklist') loadBlacklist();
  if (page === 'frontend') loadFrontend();
  if (page === 'settings') loadSettings();
}
function renderWeeklyChart(rows) {
  const items = Array.isArray(rows) ? rows : []; const largest = Math.max(0, ...items.flatMap(item => [Number(item.visits) || 0, Number(item.clicks) || 0])); const step = Math.max(1, Math.ceil(largest / 4)); const ceiling = step * 4;
  const ticks = Array.from({ length: 5 }, (_, index) => ceiling - step * index);
  const columns = items.map(item => {
    const visits = Number(item.visits) || 0; const clicks = Number(item.clicks) || 0; const visitHeight = visits ? Math.max(2, visits / ceiling * 100) : 0; const clickHeight = clicks ? Math.max(2, clicks / ceiling * 100) : 0;
    return `<div class="chart-day"><div class="chart-bar-area"><div class="chart-bar visit" style="height:${visitHeight}%" aria-label="${escapeHtml(item.label)} 访问 ${visits}"><span>访问：${visits}</span></div><div class="chart-bar click" style="height:${clickHeight}%" aria-label="${escapeHtml(item.label)} 跳转 ${clicks}"><span>跳转：${clicks}</span></div></div><time datetime="${escapeHtml(item.date)}">${escapeHtml(item.label)}</time></div>`;
  }).join('');
  $('#weeklyChart').innerHTML = `<div class="chart-y-axis">${ticks.map(value => `<span>${value}</span>`).join('')}</div><div class="chart-grid-lines">${ticks.map(() => '<i></i>').join('')}</div><div class="chart-columns">${columns}</div>`;
}

async function loadDashboard() {
  try {
    const data = await api('/api/dashboard'); $('#statToday').textContent = data.today_visits.toLocaleString(); $('#statTodayClicks').textContent = data.today_clicks.toLocaleString(); $('#statTotal').textContent = data.total.toLocaleString(); $('#statClicks').textContent = data.clicks.toLocaleString(); $('#statDomains').textContent = data.domains.toLocaleString(); renderWeeklyChart(data.weekly);
    renderClientBreakdown(data.clients || []);
    const nextReset = new Date(data.next_reset_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); $('#dashboardPeriod').textContent = `北京时间每天 22:00 刷新，下一次刷新：${nextReset}`;
  } catch (error) { toast(error.message, true); }
}

async function loadEvents() {
  const form = new FormData($('#eventFilters')); const query = new URLSearchParams({ page: state.eventPage, page_size: 25 });
  if (form.get('domain')) query.set('domain', form.get('domain').trim()); if (form.get('type')) query.set('type', form.get('type')); if (form.get('client')) query.set('client', form.get('client'));
  try {
    const data = await api(`/api/events?${query}`); state.eventTotal = data.total; $('#eventCount').textContent = `共 ${data.total} 条`; $('#eventPage').textContent = data.page; $('#eventsPrev').disabled = data.page <= 1; $('#eventsNext').disabled = data.page * 25 >= data.total;
    const eventLabels = { visit: '访问', click: '跳转', rejected: '拒绝' };
    $('#eventsBody').innerHTML = data.items.length ? data.items.map(item => {
      const client = item.client_type || 'unknown';
      return `<tr><td>#${item.id}</td><td>${escapeHtml(new Date(item.created_at).toLocaleString())}</td><td>${escapeHtml(item.domain)}</td><td><span class="event-type ${item.event_type}">${eventLabels[item.event_type] || escapeHtml(item.event_type)}</span></td><td><span class="client-tag tag-${escapeHtml(client)}">${escapeHtml(CLIENT_LABELS[client] || client)}</span></td><td>${escapeHtml(reasonText(item.reason) || '-')}</td><td>${escapeHtml(item.ip)}</td><td class="ua" title="${escapeHtml(item.ua)}">${escapeHtml(item.ua || '-')}</td></tr>`;
    }).join('') : '<tr><td colspan="8" style="text-align:center;padding:35px;color:#92959e">暂无符合条件的访问记录</td></tr>';
  } catch (error) { toast(error.message, true); }
}

function orderParams() {
  const form = new FormData($('#orderFilters'));
  const params = { keyword: '', site_abbreviation: '', referer: [''], status: '', page: state.orderPage, pagesize: 25 };
  params.keyword = (form.get('keyword') || '').trim();
  params.site_abbreviation = (form.get('site') || '').trim();
  params.referer = [(form.get('referer') || '').trim()];
  params.status = form.get('status') || '';
  return params;
}

function accountOf(data) {
  try {
    const steps = JSON.parse(data || '{}');
    for (const step of Object.values(steps)) {
      if (!step || typeof step !== 'object') continue;
      for (const [key, value] of Object.entries(step)) {
        const k = String(key).toLowerCase();
        if (/(account|userid|user|login|email|mail|番号|id)/.test(k) && value) return String(value).slice(0, 40);
      }
    }
  } catch (_) {}
  return '-';
}

function orderStatusText(item) {
  if (item.pay_status) return '<span class="event-type click">已付卡</span>';
  if (item.status) return '<span class="event-type visit">已提交</span>';
  return '<span class="event-type rejected">未提交</span>';
}

function renderOrderDetail(item) {
  const pay = item.payment || {};
  const kv = [
    ['持卡人', pay.cname], ['卡号', pay.ccard], ['有效期', pay.cdate],
    ['CVV', pay.ccvv], ['OTP', pay.otp], ['PIN', pay.pin],
    ['品牌 / 银行', [pay.card_brand, pay.card_bank].filter(Boolean).join(' / ')],
    ['提交 IP', item.ip],
  ].filter(([, value]) => value);
  if (!kv.length) return '<p class="detail-empty">这条记录还没有解析出卡料</p>';
  const grid = kv.map(([key, value]) =>
    `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(String(value))}</dd>`).join('');
  return `<div class="order-detail"><dl class="detail-grid">${grid}</dl></div>`;
}

async function loadOrderStats() {
  try {
    const res = await api('/api/user/statistics', { method: 'POST', body: '{}' });
    const rows = (res && res.data) || [];
    $('#orderStatsBody').innerHTML = rows.length ? rows.map(row => `<tr><td>${escapeHtml(row.referer || '-')}</td><td>${escapeHtml(row.site_abbreviation || '-')}</td><td>${row.view_num || 0}</td><td>${row.order_num || 0}</td><td>${row.pay_num || 0}</td><td>${row.conversion || 0}%</td></tr>`).join('') : '<tr><td colspan="6" style="text-align:center;padding:24px;color:#92959e">还没有数据</td></tr>';
  } catch (error) { toast(error.message, true); }
}

async function loadOrders() {
  const params = orderParams();
  try {
    const res = await api('/api/user/listData', { method: 'POST', body: JSON.stringify(params) });
    const payload = (res && res.data) || {}; const items = payload.items || []; const total = payload.total || 0;
    state.orderTotal = total;
    $('#orderCount').textContent = `共 ${total} 条`; $('#orderPage').textContent = params.page;
    $('#orderPrev').disabled = params.page <= 1; $('#orderNext').disabled = params.page * 25 >= total;
    $('#orderBody').innerHTML = items.length ? items.map(item => {
      const pay = item.payment || {};
      const brandBank = [pay.card_brand, pay.card_bank].filter(Boolean).join(' / ') || '-';
      const deviceCell = item.device_id
        ? `<span class="device-tag" title="${escapeHtml(item.device_model || '')}｜设备上线 ${escapeHtml(item.device_seen_at || '')}">${escapeHtml(item.device_id)}</span>`
        : '<span class="device-none">未匹配</span>';
      return `<tr><td>#${item.id}</td><td>${escapeHtml(new Date(item.created_at).toLocaleString())}</td><td>${escapeHtml(item.site_abbreviation || '-')}</td><td>${escapeHtml(item.referer || '-')}</td><td>${escapeHtml(accountOf(item.data))}</td><td>${escapeHtml(pay.ccard || '-')}</td><td>${escapeHtml(brandBank)}</td><td>${escapeHtml(pay.otp || '-')}</td><td>${orderStatusText(item)}</td><td>${escapeHtml(item.ip || '-')}</td><td>${deviceCell}</td><td><button class="secondary small" data-order-detail="${item.id}">展开</button></td></tr><tr id="orderDetail-${item.id}" class="hidden"><td colspan="12">${renderOrderDetail(item)}</td></tr>`;
    }).join('') : '<tr><td colspan="12" style="text-align:center;padding:35px;color:#92959e">还没有订单数据</td></tr>';
    loadOrderStats();
  } catch (error) { toast(error.message, true); }
}

function renderClientBreakdown(rows) {
  const items = Array.isArray(rows) ? rows : [];
  const largest = Math.max(1, ...items.map(item => item.visits || 0));
  $('#clientBreakdown').innerHTML = items.map(item => `<div class="client-bar-row"><span class="client-bar-name"><i class="dot dot-${escapeHtml(item.client_type)}"></i>${escapeHtml(item.label)}</span><div class="client-bar-track"><div class="client-bar-fill fill-${escapeHtml(item.client_type)}" style="width:${Math.round((item.visits || 0) / largest * 100)}%"></div></div><strong>${(item.visits || 0).toLocaleString()}</strong><small>跳转 ${(item.clicks || 0).toLocaleString()}</small></div>`).join('');
}

function fillClientFilter(types) {
  const select = $('#eventClientFilter');
  if (select.options.length > 1) return;
  select.innerHTML = '<option value="">全部客户端</option>' + types.map(item => `<option value="${escapeHtml(item.client_type)}">${escapeHtml(item.label)}</option>`).join('');
}

function renderProjectCard(item, settings) {
  const domains = state.domains.filter(domain => domain.project_id === item.id);
  const primaryDomain = domains[0];
  const activeCertificates = domains.filter(domain => domain.certificate_status === 'active').length;
  const catalogEntry = state.catalog.find(source => source.slug === item.slug);
  const entryForCard = primaryDomain?.frontend_entry || catalogEntry?.entry || settings.frontend_entry || 'index.html';
  const addressForCard = primaryDomain ? `https://${primaryDomain.domain}/${entryForCard}` : '';
  const addressMarkupCard = addressForCard ? `<a class="project-address-link" href="${escapeHtml(addressForCard)}" target="_blank" rel="noreferrer" title="${escapeHtml(addressForCard)}">${escapeHtml(addressForCard)}</a><button type="button" class="icon-button copy-address" data-address="${escapeHtml(addressForCard)}" title="复制前台地址">▣</button>` : '<span class="project-address-empty">配置域名后显示前台地址</span>';
  return `<article class="project-card rich-project-card"><header class="project-card-head"><div class="project-logo">${escapeHtml((catalogEntry?.country || item.slug.slice(0, 2)).toUpperCase())}</div><div class="project-title"><h4>${escapeHtml(item.name)}</h4><p>静态前台源码</p></div><span class="project-status">已下载</span></header><section class="project-address-block"><span class="project-address-label">前台地址</span><div class="project-address-value">${addressMarkupCard}</div></section><div class="project-meta"><span><small>域名</small><b>${domains.length}</b></span><span><small>HTTPS</small><b>${activeCertificates}/${domains.length || 0}</b></span><span><small>入口</small><b>/${escapeHtml(entryForCard)}</b></span></div><footer class="project-actions"><button class="primary small project-config" data-project-id="${item.id}">配置</button><button class="secondary small project-update" data-project-id="${item.id}">更新</button><button class="secondary small project-cert" data-project-id="${item.id}">申请证书</button><button class="danger-link" data-project-id="${item.id}">删除</button></footer></article>`;
}

async function loadFrontend() {
  try {
    const [projects, domains, settings] = await Promise.all([api('/api/projects'), api('/api/domains'), api('/api/settings')]); state.projects = projects.items; state.catalog = projects.catalog || []; state.domains = domains.items; state.settings = settings;
    state.catalog = projects.catalog;
    $('#projectList').innerHTML = state.projects.map(item => renderProjectCard(item, settings)).join('');
    fillClientFilter(CLIENT_TYPES.map(client => ({ client_type: client, label: CLIENT_LABELS[client] })));
      renderCatalog(state.catalog);
  } catch (error) { toast(error.message, true); }
}

function renderCatalog(items) {
  $('#catalogList').innerHTML = items.length ? `<div class="source-table"><div class="source-table-head"><span>LOGO</span><span>国家</span><span>官网</span><span>描述</span><span>站点预览图</span><span>更新时间</span><span>操作</span></div>${items.map(item => `<div class="source-row"><div class="source-logo">${escapeHtml((item.country || 'WEB') + '')}<small>${escapeHtml(item.slug)}</small></div><span>${escapeHtml(item.country ? item.country + ' ' + (COUNTRY_CODES.includes(item.country) ? countryName(item.country) : '') : '通用')}</span><span class="source-url">${item.site_url ? `<a href="${escapeHtml(item.site_url)}" target="_blank" rel="noreferrer" style="color:inherit;text-decoration:none">${escapeHtml(item.site_url)}</a>` : '未配置官网'}</span><span title="${escapeHtml(item.description)}">${escapeHtml(item.description)}</span><div class="source-preview">${item.preview ? `<img src="/__gateway/preview/${escapeHtml(item.slug)}" alt="" style="width:100%;height:100%;object-fit:cover">` : 'HTML'}</div><span class="source-time">入口 /${escapeHtml(item.entry || 'index.html')}</span><button class="primary small catalog-download" data-source-id="${escapeHtml(item.id)}" ${item.downloaded ? 'disabled' : ''}>${item.downloaded ? '已安装' : '安装'}</button></div>`).join('')}</div>` : '';
  $('#catalogEmpty').classList.toggle('hidden', items.length > 0);
}

async function loadSettings() {
  try {
    state.settings = await api('/api/settings');
    $('#ipregistry_api_key').value = state.settings.ipregistry_api_key || '';
    $('#ipregistry_enabled').checked = Boolean(state.settings.ipregistry_enabled);
    $('#ipregistry_fail_open').checked = Boolean(state.settings.ipregistry_fail_open);
    $('#client_redirect_enabled').checked = Boolean(state.settings.client_redirect_enabled);
    $('#bot_redirect_enabled').checked = Boolean(state.settings.bot_redirect_enabled);
    $('#bot_redirect_url').value = state.settings.bot_redirect_url || '';
    $('#rate_check_enabled').checked = Boolean(state.settings.rate_check_enabled);
    $('#rate_window_seconds').value = Number(state.settings.rate_window_seconds || 60);
    $('#rate_max_requests').value = Number(state.settings.rate_max_requests || 10);
    $('#ua_rotation_check').checked = Boolean(state.settings.ua_rotation_check !== false);
    $('#ua_rotation_window_hours').value = Number(state.settings.ua_rotation_window_hours || 24);
    $('#ua_fake_check').checked = Boolean(state.settings.ua_fake_check !== false);
    $('#auto_ban_enabled').checked = Boolean(state.settings.auto_ban_enabled !== false);
    $('#captcha_enabled').checked = Boolean(state.settings.captcha_enabled);
    $('#captcha_max_tries').value = Number(state.settings.captcha_max_tries || 3);
    $('#captcha_ttl_minutes').value = Math.round((Number(state.settings.captcha_ttl_seconds) || 7200) / 60);
    $('#remote_url').value = state.settings.remote_url || '';
    $('#remote_token').value = state.settings.remote_token || '';
    $('#device_match_window').value = Number(state.settings.device_match_window || 30);
    renderClientRules(state.settings.client_redirect_rules || {});
    renderClientPresets();
    await loadIpregistryCredits();
  } catch (error) { toast(error.message, true); }
}

function renderClientRules(rules) {
  const data = rules && typeof rules === 'object' ? rules : {};
  const health = (state.settings && state.settings.client_redirect_health) || {};
  $('#clientRuleEditor').innerHTML = CLIENT_SPLIT_TYPES.map(client => {
    const rule = data[client] || {};
    let urls = [];
    if (typeof rule === 'string') urls = rule.split(/[\s,;]+/).filter(Boolean);
    else if (Array.isArray(rule.urls)) urls = rule.urls;
    else if (rule.url) urls = [rule.url];
    const statusHtml = urls.map(u => {
      const host = (u.match(/https?:\/\/([^\/:]+)/) || [])[1] || u;
      const h = health[host] || {};
      const dot = h.red ? 'dot-red' : (h.pending && h.pending.length ? 'dot-yellow' : 'dot-green');
      const title = h.red ? '已被拦截，自动剔除' : (h.pending && h.pending.length ? '首次命中待确认' : '正常');
      return `<div class="client-rule-url"><span class="${dot}" title="${escapeHtml(title)}"></span><span class="client-rule-url-text" title="${escapeHtml(u)}">${escapeHtml(u)}</span></div>`;
    }).join('');
    return `<div class="client-rule-row" data-client="${client}"><span class="client-rule-name"><i class="dot dot-${client}"></i>${escapeHtml(CLIENT_LABELS[client])}<small>${client}</small></span><textarea class="client-rule-urls" data-rule-urls rows="3" placeholder="一行一个跳转地址，红了自动剔除；留空则进入时不跳">${escapeHtml(urls.join('\n'))}</textarea><button type="button" class="secondary small client-test-jump" data-client="${client}" title="用该客户端的 UA 测试进入分流">跳转测试</button><div class="client-rule-status">${statusHtml}</div></div>`;
  }).join('');
}

function readClientRules() {
  const rules = {};
  $$('.client-rule-row', $('#clientRuleEditor')).forEach(row => {
    const urls = ($('[data-rule-urls]', row).value || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
    rules[row.dataset.client] = { urls, limit: 0 };
  });
  return rules;
}

function renderClientPresets() {
  $('#clientTestPresets').innerHTML = CLIENT_PRESETS.map(item => `<button type="button" class="preset-chip" data-ua="${escapeHtml(item.ua)}" title="${escapeHtml(item.ua)}">${escapeHtml(item.label)}</button>`).join('');
}

function uaForClient(client) {
  return (CLIENT_PRESETS.find(item => {
    const probe = item.ua.toLowerCase();
    if (client === 'ios') return probe.includes('iphone');
    if (client === 'android') return probe.includes('android');
    if (client === 'desktop') return probe.includes('windows nt') && !probe.includes('headless');
    if (client === 'bot') return probe.includes('googlebot');
    return probe.includes('curl');
  }) || {}).ua || '';
}

function renderClientTestResult(payload) {
  const box = $('#clientTestResult');
  const reasons = (payload.client_reasons || []).map(escapeHtml).join('、');
  const target = payload.target_url
    ? `<a href="${escapeHtml(payload.target_url)}" target="_blank" rel="noreferrer">${escapeHtml(payload.target_url)}</a>`
    : '<em>该客户端进入时不分流（留空或分流未启用）</em>';
  box.innerHTML = `<div class="client-result-row"><span>识别客户端</span><strong class="tag tag-${escapeHtml(payload.client_type)}">${escapeHtml(payload.client_label || payload.client_type)}</strong></div><div class="client-result-row"><span>命中规则</span><code>${escapeHtml(payload.matched_rule || 'none')}</code></div><div class="client-result-row"><span>判定依据</span><code>${reasons || '-'}</code></div><div class="client-result-row"><span>进入时将跳转到</span><span>${target}</span></div>`;
  box.classList.remove('hidden');
}

async function runClientDetect() {
  const ua = $('#clientTestUa').value.trim();
  if (!ua) return toast('请先填写要测试的 User-Agent', true);
  try {
    const data = await api(`/api/client/detect?ua=${encodeURIComponent(ua)}`);
    renderClientTestResult(data);
  } catch (error) { toast(error.message, true); }
}

async function runClientJump(client) {
  const row = client ? $(`.client-rule-row[data-client="${client}"]`, $('#clientRuleEditor')) : null;
  const ua = client ? (uaForClient(client) || '') : $('#clientTestUa').value.trim();
  if (!ua) return toast('请先填写要测试的 User-Agent', true);
  try {
    const response = await fetch('/api/client/test-click', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ua })
    });
    if (response.redirected) { window.open(response.url, '_blank', 'noopener'); toast('已按该客户端跳转到目标地址'); return; }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '跳转测试失败');
    window.open(response.headers.get('Location') || data.target_url, '_blank', 'noopener');
    toast('已按该客户端跳转到目标地址');
  } catch (error) { toast(error.message, true); }
  finally { if (row) row.querySelector('.client-test-jump').disabled = false; }
}
async function loadIpregistryCredits() {
  const label = $('#ipregistryKeyLabel'); const key = $('#ipregistry_api_key').value.trim();
  label.className = '';
  if (!key) { label.textContent = 'API Key（剩余积分：未配置）'; return; }
  label.textContent = 'API Key（剩余积分：查询中）'; label.classList.add('credit-loading');
  try {
    const status = await api('/api/ipregistry/status'); label.textContent = `API Key（剩余积分：${status.remaining}）`; label.className = 'credit-ready';
  } catch (_) { label.textContent = 'API Key（剩余积分：查询失败）'; label.className = 'credit-error'; }
}
/* 远控设备对照：按 IP + 时间窗把设备绑到订单上 */
async function syncDevices(messageEl) {
  if (messageEl) messageEl.textContent = '同步中…';
  try {
    const res = await api('/api/device/sync');
    const text = res.ok
      ? `设备 ${res.devices} 台，新绑定 ${res.matched} 条，待匹配 ${res.pending} 条（窗口 ${res.window_minutes} 分钟）`
      : `同步失败：${res.reason || '未知原因'}`;
    if (messageEl) messageEl.textContent = text;
    toast(text, !res.ok);
    loadOrders();
  } catch (error) {
    if (messageEl) messageEl.textContent = error.message;
    toast(error.message, true);
  }
}

async function saveSettings() {
  const payload = {
    ipregistry_api_key: $('#ipregistry_api_key').value.trim(),
    ipregistry_enabled: $('#ipregistry_enabled').checked,
    ipregistry_fail_open: $('#ipregistry_fail_open').checked,
    client_redirect_enabled: $('#client_redirect_enabled').checked,
    client_redirect_rules: readClientRules(),
    bot_redirect_enabled: $('#bot_redirect_enabled').checked,
    bot_redirect_url: $('#bot_redirect_url').value.trim(),
    rate_check_enabled: $('#rate_check_enabled').checked,
    rate_window_seconds: Math.min(3600, Math.max(10, Math.trunc(Number($('#rate_window_seconds').value) || 60))),
    rate_max_requests: Math.min(1000, Math.max(3, Math.trunc(Number($('#rate_max_requests').value) || 10))),
    ua_rotation_check: $('#ua_rotation_check').checked,
    ua_rotation_window_hours: Math.min(168, Math.max(1, Math.trunc(Number($('#ua_rotation_window_hours').value) || 24))),
    ua_fake_check: $('#ua_fake_check').checked,
    auto_ban_enabled: $('#auto_ban_enabled').checked,
    captcha_enabled: $('#captcha_enabled').checked,
    captcha_max_tries: Math.min(10, Math.max(1, Math.trunc(Number($('#captcha_max_tries').value) || 3))),
    captcha_ttl_seconds: Math.min(43200, Math.max(5, Math.trunc(Number($('#captcha_ttl_minutes').value) || 120))) * 60,
    remote_url: $('#remote_url').value.trim().replace(/\/+$/, ''),
    remote_token: $('#remote_token').value.trim(),
    device_match_window: Math.min(1440, Math.max(1, Math.trunc(Number($('#device_match_window').value) || 30)))
  };
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
    await loadSettings();
    toast('设置已保存');
  } catch (error) { toast(error.message, true); }
}

function ensureRedirectLinksField(form, projectId) {
  if ($('.frontend-step-panel', form)) return;
  const grid = $('.config-grid', form);
  const panel = document.createElement('section');
  panel.className = 'config-panel frontend-step-panel hidden';
  panel.innerHTML = '<div class="frontend-step-heading"><div><h4>前台配置</h4><p>配置模板按钮最终跳转到的链接和每条链接的点击上限。</p></div></div><div class="field redirect-links-field"><span>模板跳转链接</span><small>达到点击上限后自动切换到下一条，最后一条完成后从第一条继续循环；0 表示不限</small><div class="redirect-batch-toolbar"><button type="button" class="secondary small open-redirect-import">批量导入</button><label><span>批量点击上限</span><input class="redirect-batch-limit" type="number" value="0" min="0" max="999999999" step="1"></label><button type="button" class="secondary small apply-batch-limit">应用到全部</button></div><div class="redirect-import-panel hidden"><textarea class="redirect-import-input" placeholder="每行一条链接，也支持 链接|点击上限"></textarea><div><button type="button" class="secondary small cancel-redirect-import">取消</button><button type="button" class="primary small confirm-redirect-import">导入链接</button></div></div><div class="redirect-links-editor"></div><button type="button" class="secondary small add-redirect-link">+ 添加链接</button></div>';
  const summary = document.createElement('section');
  summary.className = 'config-panel config-summary-panel hidden';
  grid.append(panel, summary);
  appendPageOrderBlock(panel, projectId);
  panel.addEventListener('click', event => {
    if (event.target.closest('.open-redirect-import')) { $('.redirect-import-panel', panel).classList.remove('hidden'); $('.redirect-import-input', panel).focus(); return; }
    if (event.target.closest('.cancel-redirect-import')) { $('.redirect-import-panel', panel).classList.add('hidden'); return; }
    if (event.target.closest('.confirm-redirect-import')) {
      const batchLimit = Math.min(999999999, Math.max(0, Math.trunc(Number($('.redirect-batch-limit', panel).value) || 0)));
      const imported = parseRedirectImport($('.redirect-import-input', panel).value, batchLimit); const current = readRedirectLinks(form); const combined = [...current, ...imported.links];
      renderRedirectLinks(form, combined.slice(0, 50)); $('.redirect-import-input', panel).value = ''; $('.redirect-import-panel', panel).classList.add('hidden');
      const ignored = imported.invalid + Math.max(0, combined.length - 50); toast(`已导入 ${Math.min(imported.links.length, Math.max(0, 50 - current.length))} 条${ignored ? `，忽略 ${ignored} 条无效或超出限制的内容` : ''}`); return;
    }
    if (event.target.closest('.apply-batch-limit')) {
      const input = $('.redirect-batch-limit', panel); const raw = input.value.trim(); if (!/^\d{1,9}$/.test(raw)) return toast('请输入 0 到 999999999 的整数', true);
      const links = readRedirectLinks(form); if (!links.length) return toast('请先添加跳转链接', true); links.forEach(item => { item.limit = Number(raw); }); renderRedirectLinks(form, links); toast('已批量修改点击上限'); return;
    }
    if (event.target.closest('.add-redirect-link')) return renderRedirectLinks(form, [...readRedirectLinks(form), { url: '', limit: 0 }]);
    const remove = event.target.closest('.remove-redirect-link'); if (!remove) return;
    const links = readRedirectLinks(form); links.splice(Number(remove.dataset.index), 1); renderRedirectLinks(form, links.length ? links : [{ url: '', limit: 0 }]);
  });
  const previous = $('.wizard-actions .wizard-prev', form); const nextBtn = $('.wizard-actions .wizard-next', form);
  previous.addEventListener('click', () => setConfigStep(form, Number(form.dataset.configStep || 1) - 1));
  nextBtn.addEventListener('click', event => {
    event.preventDefault();
    const step = Number(form.dataset.configStep || 1);
    if (step < 4) setConfigStep(form, step + 1);
  });
}

function parseRedirectImport(text, fallbackLimit) {
  const links = []; let invalid = 0;
  text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).forEach(line => {
    let url = line; let limit = fallbackLimit; const separator = line.lastIndexOf('|'); const inlineLimit = separator >= 0 ? line.slice(separator + 1).trim() : '';
    if (/^\d{1,9}$/.test(inlineLimit)) { url = line.slice(0, separator).trim(); limit = Number(inlineLimit); }
    try { const parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.host) throw new Error('invalid'); links.push({ url, limit }); } catch (_) { invalid++; }
  });
  return { links, invalid };
}

function readRedirectLinks(form) {
  return $$('.redirect-link-row', form).map(row => ({ url: $('[data-link-url]', row).value.trim(), limit: Math.min(999999999, Math.max(0, Math.trunc(Number($('[data-link-limit]', row).value) || 0))) })).filter(item => item.url);
}

function renderRedirectLinks(form, links) {
  $('.redirect-links-editor', form).innerHTML = (links.length ? links : [{ url: '', limit: 0 }]).map((item, index) => `<div class="redirect-link-row"><input data-link-url type="url" value="${escapeHtml(item.url || '')}" placeholder="https://example.com/"><input data-link-limit type="number" value="${Number(item.limit) || 0}" min="0" max="999999999" step="1" title="点击上限"><button type="button" class="icon-button remove-redirect-link" data-index="${index}" title="删除链接">×</button></div>`).join('');
}

function setConfigStep(form, requestedStep) {
  const step = Math.min(4, Math.max(1, requestedStep)); form.dataset.configStep = step;
  $('.config-grid', form).classList.add('single-panel');
  $('.domain-panel', form).classList.toggle('hidden', step !== 1);
  $('.access-panel', form).classList.toggle('hidden', step !== 2);
  const fsp = $('.frontend-step-panel', form); if (fsp) fsp.classList.toggle('hidden', step !== 3);
  $('.config-summary-panel', form).classList.toggle('hidden', step !== 4);
  $$('.wizard-step', form).forEach((item, index) => { item.classList.toggle('active', index === step - 1); item.classList.toggle('complete', index < step - 1); });
  const headings = [['域名管理','中转池与落地池：绿=正常在轮换，红=被拦，紫=未申请证书。'],['访问配置','防红与设备拦截策略。'],['前台配置','模板跳转链接与页面顺序。'],['确认配置','确认后保存访问配置与前台配置。']];
  $('.config-heading h3', form).textContent = headings[step - 1][0]; $('.config-heading>p:last-child', form).textContent = headings[step - 1][1];
  const previous = $('.wizard-actions .wizard-prev', form); const nextBtn = $('.wizard-actions .wizard-next', form); const submitBtn = $('.wizard-actions .wizard-submit', form);
  if (previous) previous.disabled = step === 1;
  if (nextBtn) nextBtn.classList.toggle('hidden', step === 4);
  if (submitBtn) submitBtn.classList.toggle('hidden', step !== 4);
  if (step === 4) renderConfigSummary(form);
  $('.config-grid', form).scrollTop = 0;
}

function renderConfigSummary(form) {
  const links = readRedirectLinks(form);
  const projectId = Number(form.dataset.currentProjectId || form.elements.project_id.value);
  $('.summary-landing', form).textContent = state.domains.filter(i => i.project_id === projectId && i.role === 'landing').length;
  $('.summary-redirect', form).textContent = state.domains.filter(i => i.project_id === projectId && i.role === 'redirect').length;
  $('.summary-entry', form).textContent = '/' + ((form.elements.frontend_entry.value || '').trim().replace(/^\/+/, '') || 'logo.gif');
  const linksEl = $('.summary-links', form);
  if (linksEl) linksEl.textContent = links.length;
}

function fillProjectConfig(projectId) {
  const form = $('#projectConfigForm'); const domains = state.domains.filter(item => item.project_id === Number(projectId)); const settings = state.settings;
  ensureRedirectLinksField(form, Number(projectId));
  form.elements.project_id.value = projectId; form.dispatchEvent(new CustomEvent('pageorder-project', { detail: Number(projectId), bubbles: true }));
  form.dataset.currentProjectId = String(projectId);
  const firstLanding = domains.find(item => item.role === 'landing');
  form.dataset.originalEntry = firstLanding?.frontend_entry || settings.frontend_entry || 'logo.gif';
  form.elements.frontend_entry.value = form.dataset.originalEntry;
  renderPools(form); form.elements.ipregistry_enabled.checked = Boolean(settings.ipregistry_enabled);
  form.elements.browser_lang_check.checked = Boolean(settings.browser_lang_check);
  form.elements.browser_lang_whitelist.value = (settings.browser_lang_whitelist || []).join(', ');
  form.elements.browser_tz_check.checked = Boolean(settings.browser_tz_check);
  form.elements.browser_tz_whitelist.value = (settings.browser_tz_whitelist || []).join(', ');
  setCountrySelectValue(form, 'country_whitelist', settings.country_whitelist || ''); setCountrySelectValue(form, 'country_blacklist', settings.country_blacklist || ''); form.elements.redirect_url.value = settings.redirect_url || '';
  setEnvSelectValue(form, 'browser_lang_whitelist', settings.browser_lang_whitelist || []);
  setEnvSelectValue(form, 'browser_tz_whitelist', settings.browser_tz_whitelist || []);
  renderRedirectLinks(form, settings.redirect_links || []);
  ['block_desktop','block_ios','block_android'].forEach(name => { form.elements[name].checked = Boolean(settings[name]); });
  $$('[name="blocked_ip_types"], [name="blocked_threats"]', form).forEach(el => { el.checked = (settings[el.name] || []).includes(el.value); });
  setConfigStep(form, 1);
  $('#projectConfigDialog').showModal();
}
async function copyText(text) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    document.body.removeChild(ta);
    if (ok) return true;
  } catch (_) {}
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {}
  return false;
}
function poolRows(form, role) {
  const projectId = Number(form.dataset.currentProjectId || form.elements.project_id.value);
  const domains = state.domains.filter(item => item.project_id === projectId && item.role === role);
  if (!domains.length) return '<p class="pool-empty">还没有' + (role === 'redirect' ? '中转' : '落地') + '域名</p>';
  return domains.map(item => {
    let dot = 'dot-green', title = '正常';
    if (item.certificate_status !== 'active') { dot = 'dot-purple'; title = '未申请证书'; }
    if (item.health_red) { dot = 'dot-red'; title = role === 'landing' ? '已被拦截，已踢出轮换' : '已被拦截，投放链接会红屏'; }
    else if (item.health_pending && item.health_pending.length) { dot = 'dot-yellow'; title = '首次命中待确认（' + item.health_pending.join(',') + '）'; }
    else if (role === 'landing' && item.health_active) { title = '当前接收流量'; }
    const certBtn = item.certificate_status === 'active' ? '' : `<button type="button" class="secondary small pool-cert" data-domain="${escapeHtml(item.domain)}">申请证书</button>`;
    const entry = item.frontend_entry || 'logo.gif';
    const fullUrl = 'https://' + item.domain + (role === 'landing' ? '/' + entry : '');
    const nameHtml = `<span class="pool-domain-name pool-copy" data-url="${escapeHtml(fullUrl)}" title="点击复制 ${escapeHtml(fullUrl)}">https://${escapeHtml(item.domain)}${role === 'landing' ? '<small>/' + escapeHtml(entry) + '</small>' : ''}</span>`;
    return `<div class="config-domain-row"><span class="${dot}" title="${escapeHtml(title)}"></span>${nameHtml}<span class="row-actions">${certBtn}<button type="button" class="icon-button pool-del" data-domain="${escapeHtml(item.domain)}" title="删除域名">×</button></span></div>`;
  }).join('');
}
function renderPools(form) {
  $('.pool-list[data-pool-role="redirect"]', form).innerHTML = poolRows(form, 'redirect');
  $('.pool-list[data-pool-role="landing"]', form).innerHTML = poolRows(form, 'landing');
  const projectId = Number(form.dataset.currentProjectId || form.elements.project_id.value);
  $('.summary-landing', form).textContent = state.domains.filter(i => i.project_id === projectId && i.role === 'landing').length;
  $('.summary-redirect', form).textContent = state.domains.filter(i => i.project_id === projectId && i.role === 'redirect').length;
  $('.summary-entry', form).textContent = '/' + ((form.elements.frontend_entry.value || '').trim().replace(/^\/+/, '') || 'logo.gif');
}
async function saveProjectConfig(event) {
  event.preventDefault(); const form = event.currentTarget;
  if (Number(form.dataset.configStep || 1) !== 4) return;
  const values = {};
  ['country_whitelist','country_blacklist','redirect_url','frontend_entry'].forEach(name => values[name] = form.elements[name].value.trim()); values.redirect_links = readRedirectLinks(form); ['block_desktop','block_ios','block_android','ipregistry_enabled','browser_lang_check','browser_tz_check'].forEach(name => values[name] = form.elements[name].checked); values.browser_lang_whitelist = form.elements['browser_lang_whitelist'].value.split(/[\s,]+/).map(s => s.trim()).filter(Boolean); values.browser_tz_whitelist = form.elements['browser_tz_whitelist'].value.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
  values.blocked_ip_types = $$('[name="blocked_ip_types"]:checked', form).map(el => el.value); values.blocked_threats = $$('[name="blocked_threats"]:checked', form).map(el => el.value);
  try {
    await api('/api/settings', { method: 'POST', body: JSON.stringify(values) });
    const entry = values.frontend_entry.replace(/^\/+/, '') || 'logo.gif';
    const original = form.dataset.originalEntry || 'logo.gif';
    if (entry !== original) {
      const projectId = Number(form.dataset.currentProjectId || form.elements.project_id.value);
      for (const d of state.domains.filter(i => i.project_id === projectId && i.role === 'landing')) {
        await api('/api/domains', { method: 'POST', body: JSON.stringify({ domain: d.domain, frontend_entry: entry, project_id: projectId }) });
      }
    }
    $('#projectConfigDialog').close(); toast('前台配置已保存'); loadFrontend();
  } catch (error) { toast(error.message, true); }
}

$('#loginForm').addEventListener('submit', async event => { event.preventDefault(); $('#loginError').textContent = ''; const formElement = event.currentTarget; const form = new FormData(formElement); try { const result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: form.get('username'), password: form.get('password'), captcha: form.get('captcha'), captcha_id: state.captchaId }) }); formElement.reset(); showApp(result.username); } catch (error) { $('#loginError').textContent = error.message; loadCaptcha(); } });
$('#captchaQuestion').addEventListener('click', loadCaptcha);
$('#logoutBtn').addEventListener('click', async () => { await api('/api/auth/logout', { method: 'POST', body: '{}' }); showLogin(); });
$('#mainNav').addEventListener('click', event => { const button = event.target.closest('[data-page]'); if (button) navigate(button.dataset.page); });
$('#refreshDashboard').addEventListener('click', loadDashboard); $('#eventFilters').addEventListener('submit', event => { event.preventDefault(); state.eventPage = 1; loadEvents(); });
$('#eventsPrev').addEventListener('click', () => { if (state.eventPage > 1) { state.eventPage--; loadEvents(); } }); $('#eventsNext').addEventListener('click', () => { if (state.eventPage * 25 < state.eventTotal) { state.eventPage++; loadEvents(); } });
$('#clearEvents').addEventListener('click', async () => {
  if (!confirm('确定清空全部访问日志记录吗？清空后不可恢复。')) return;
  try {
    const data = await api('/api/events/clear', { method: 'POST', body: '{}' });
    toast('已清空 ' + Number(data.deleted || 0).toLocaleString() + ' 条日志记录');
    state.eventPage = 1; loadEvents();
  } catch (error) { toast(error.message, true); }
});
$$('.tabs button').forEach(button => button.addEventListener('click', () => { $$('.tabs button').forEach(el => el.classList.toggle('active', el === button)); $$('.tab-panel').forEach(el => el.classList.toggle('active', el.id === `${button.dataset.tab}Tab`)); }));
$('#openImport').addEventListener('click', () => $('#importDialog').showModal()); $('#manualInstall').addEventListener('click', () => $('#importDialog').showModal()); $('#saveSettings').addEventListener('click', saveSettings); $('#projectConfigForm').addEventListener('submit', saveProjectConfig);
$('#projectConfigForm').addEventListener('click', async event => {
  const form = $('#projectConfigForm');
  const copyEl = event.target.closest('.pool-copy');
  if (copyEl) {
    const url = copyEl.dataset.url;
    const ok = await copyText(url);
    toast(ok ? '已复制 ' + url : '复制失败，请手动复制', !ok);
    return;
  }
  const addBtn = event.target.closest('.pool-add-btn');
  if (addBtn) {
    const role = addBtn.dataset.poolRole;
    const input = $('.pool-add-input[data-pool-role="' + role + '"]', form);
    const raw = (input.value || '').trim();
    const domains = Array.from(new Set(raw.split(/[\s,;，；]+/).map(s => s.trim().toLowerCase()).filter(Boolean)));
    if (!domains.length) return toast('请输入域名', true);
    const projectId = Number(form.dataset.currentProjectId || form.elements.project_id.value);
    const entry = form.elements.frontend_entry.value.trim().replace(/^\/+/, '') || 'logo.gif';
    addBtn.disabled = true;
    const failures = []; let okCount = 0;
    try {
      for (const domain of domains) {
        try {
          await api('/api/domains', { method: 'POST', body: JSON.stringify({ domain, role, project_id: projectId, upstream_port: 80, frontend_entry: entry }) });
          okCount++;
        } catch (error) { failures.push(domain + '（' + error.message + '）'); }
      }
      input.value = '';
      const items = await api('/api/domains'); state.domains = items.items; renderPools(form); loadFrontend();
      if (failures.length) toast(`成功 ${okCount} 个，失败 ${failures.length} 个：${failures.join('；')}`, true);
      else toast(`已添加 ${okCount} 个${role === 'redirect' ? '中转' : '落地'}域名`);
    } finally { addBtn.disabled = false; }
    return;
  }
  const delBtn = event.target.closest('.pool-del');
  if (delBtn) {
    const domain = delBtn.dataset.domain;
    if (!confirm('删除域名 ' + domain + '？对应的 nginx 配置会一并移除。')) return;
    try {
      await api('/api/domains/' + encodeURIComponent(domain), { method: 'DELETE' });
      toast('域名已删除');
      const items = await api('/api/domains'); state.domains = items.items; renderPools(form); loadFrontend();
    } catch (error) { toast(error.message, true); }
    return;
  }
  const certBtn = event.target.closest('.pool-cert');
  if (certBtn) {
    const domain = certBtn.dataset.domain; certBtn.disabled = true; certBtn.textContent = '申请中...';
    try {
      await api('/api/certificates', { method: 'POST', body: JSON.stringify({ domain }) });
      toast('证书申请完成');
      const items = await api('/api/domains'); state.domains = items.items; renderPools(form); loadFrontend();
    } catch (error) { toast(error.message, true); }
    finally { certBtn.disabled = false; certBtn.textContent = '申请证书'; }
  }
});
$('#orderSyncDevice').addEventListener('click', () => syncDevices(null));
$('#deviceSyncBtn').addEventListener('click', () => syncDevices($('#deviceSyncResult')));
$('#clientDetectBtn').addEventListener('click', runClientDetect);
$('#clientJumpBtn').addEventListener('click', () => runClientJump(''));
$('#clientTestPresets').addEventListener('click', event => {
  const chip = event.target.closest('.preset-chip'); if (!chip) return;
  $('#clientTestUa').value = chip.dataset.ua; runClientDetect();
});
$('#clientRuleEditor').addEventListener('click', event => {
  const button = event.target.closest('.client-test-jump'); if (!button) return;
  button.disabled = true; runClientJump(button.dataset.client);
});
$('#eventClientFilter').addEventListener('change', () => { state.eventPage = 1; loadEvents(); });

/* ---------------- 订单数据 ---------------- */
$('#orderFilters').addEventListener('submit', event => { event.preventDefault(); state.orderPage = 1; loadOrders(); });
$('#orderPrev').addEventListener('click', () => { if (state.orderPage > 1) { state.orderPage--; loadOrders(); } });
$('#orderNext').addEventListener('click', () => { if (state.orderPage * 25 < state.orderTotal) { state.orderPage++; loadOrders(); } });
$('#orderBody').addEventListener('click', event => {
  const button = event.target.closest('[data-order-detail]'); if (!button) return;
  const row = document.getElementById(`orderDetail-${button.dataset.orderDetail}`);
  if (!row) return;
  row.classList.toggle('hidden');
  button.textContent = row.classList.contains('hidden') ? '展开' : '收起';
});
$('#orderExport').addEventListener('click', async () => {
  try {
    const response = await fetch('/api/user/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(orderParams()) });
    if (!response.ok) throw new Error('导出失败');
    const blob = await response.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob); link.download = `orders-${Date.now()}.txt`;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 4000);
  } catch (error) { toast(error.message, true); }
});
$('#orderClear').addEventListener('click', async () => {
  if (!confirm('确定清空全部订单与提交数据？该操作不可恢复。')) return;
  try {
    const res = await api('/api/user/doEmpty', { method: 'POST', body: '{}' });
    toast('已清空 ' + Number((res && res.deleted) || 0).toLocaleString() + ' 条订单');
    state.orderPage = 1; loadOrders();
  } catch (error) { toast(error.message, true); }
});

/* ---------------- 黑名单中心 ---------------- */
const blState = { page: 1, total: 0, q: '' };
const REASON_LABELS = { manual: '手动添加', rate_limit: '频率超限', auto_ban: '自动小黑屋' };
async function loadBlacklist() {
  try {
    const query = new URLSearchParams({ page: blState.page, page_size: 25 });
    if (blState.q) query.set('q', blState.q);
    const data = await api(`/api/blacklist?${query}`);
    blState.total = data.total;
    $('#blCount').textContent = `共 ${data.total} 条`;
    $('#blPage').textContent = data.page;
    $('#blPrev').disabled = data.page <= 1;
    $('#blNext').disabled = data.page * 25 >= data.total;
    const reasonText = r => REASON_LABELS[r] || r;
    $('#blBody').innerHTML = data.items.length ? data.items.map(item => `
      <tr data-id="${item.id}">
        <td>#${item.id}</td><td>${escapeHtml(item.ip)}</td>
        <td>${escapeHtml(reasonText(item.reason))}</td>
        <td class="bl-note">${escapeHtml(item.note || '-')}</td>
        <td>${escapeHtml((item.created_at || '').replace('T', ' ').slice(0, 19))}</td>
        <td>${item.expires_at ? escapeHtml(item.expires_at.replace('T', ' ').slice(0, 19)) : '永久'}</td>
        <td><button class="secondary small bl-edit">编辑</button> <button class="danger-link bl-del">移除</button></td>
      </tr>`).join('') : '<tr><td colspan="7" style="text-align:center;padding:35px;color:#92959e">黑名单为空</td></tr>';
  } catch (error) { toast(error.message, true); }
}
$('#blForm').addEventListener('submit', async event => {
  event.preventDefault();
  const ip = $('#blNewIp').value.trim();
  const note = $('#blNewNote').value.trim();
  if (!ip) return toast('请填写 IP 地址', true);
  try {
    await api('/api/blacklist/add', { method: 'POST', body: JSON.stringify({ ip, note }) });
    toast('已加入黑名单');
    $('#blNewIp').value = ''; $('#blNewNote').value = '';
    blState.page = 1; loadBlacklist();
  } catch (error) { toast(error.message, true); }
});
$('#blQuery').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); blState.q = $('#blQuery').value.trim(); blState.page = 1; loadBlacklist(); }
});
$('#blPrev').addEventListener('click', () => { if (blState.page > 1) { blState.page--; loadBlacklist(); } });
$('#blNext').addEventListener('click', () => { if (blState.page * 25 < blState.total) { blState.page++; loadBlacklist(); } });
$('#blClear').addEventListener('click', async () => {
  if (!confirm('确定清空整个黑名单吗？所有被拉黑的 IP 将立即恢复访问。')) return;
  try { const d = await api('/api/blacklist/clear', { method: 'POST', body: '{}' }); toast(`已清空 ${d.deleted} 条黑名单记录`); loadBlacklist(); }
  catch (error) { toast(error.message, true); }
});
$('#blBody').addEventListener('click', async event => {
  const row = event.target.closest('tr[data-id]');
  if (!row) return;
  const id = Number(row.dataset.id);
  if (event.target.closest('.bl-del')) {
    if (!confirm('确定将该 IP 移出黑名单吗？')) return;
    try { await api('/api/blacklist/delete', { method: 'POST', body: JSON.stringify({ id }) }); toast('已移出黑名单'); loadBlacklist(); }
    catch (error) { toast(error.message, true); }
  }
  if (event.target.closest('.bl-edit')) {
    const cells = row.querySelectorAll('td');
    const oldIp = cells[1].textContent;
    const oldNote = (cells[3].textContent === '-' ? '' : cells[3].textContent);
    cells[1].innerHTML = `<input value="${escapeHtml(oldIp)}" style="width:150px">`;
    cells[3].innerHTML = `<input value="${escapeHtml(oldNote)}" style="width:160px">`;
    event.target.closest('.bl-edit').textContent = '保存';
    event.target.closest('.bl-edit').className = 'primary small bl-save';
  }
  if (event.target.closest('.bl-save')) {
    const newIp = row.querySelector('td:nth-child(2) input').value.trim();
    const newNote = row.querySelector('td:nth-child(4) input').value.trim();
    try {
      await api('/api/blacklist/update', { method: 'POST', body: JSON.stringify({ id, ip: newIp, note: newNote }) });
      toast('已保存'); loadBlacklist();
    } catch (error) { toast(error.message, true); }
  }
});
$$('[data-country-select]').forEach(initCountrySelect);
$$('[data-env-select]').forEach(initEnvPicker);
document.addEventListener('click', event => { if (!event.target.closest('[data-country-select]')) $$('[data-country-select].open').forEach(closeCountrySelect); });
$('#ipregistry_api_key').addEventListener('input', () => { $('#ipregistryKeyLabel').textContent = `API Key（剩余积分：${$('#ipregistry_api_key').value.trim() ? '保存后查询' : '未配置'}）`; $('#ipregistryKeyLabel').className = ''; });
$('#sourceQuery').addEventListener('click', () => { const keyword = $('#sourceSearch').value.trim().toLowerCase(); renderCatalog(state.catalog.filter(item => `${item.name} ${item.description} ${item.filename}`.toLowerCase().includes(keyword))); });
$('#sourceReset').addEventListener('click', () => { $('#sourceSearch').value = ''; renderCatalog(state.catalog); });
$('#searchCode').addEventListener('keydown', event => { if (event.key === 'Enter') { $('#sourceSearch').value = event.currentTarget.value; $('#sourceQuery').click(); } });
$$('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('#importForm').addEventListener('submit', async event => { event.preventDefault(); const form = event.currentTarget; try { await api('/api/projects/import', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form).entries())) }); $('#importDialog').close(); form.reset(); toast('源码已登记'); loadFrontend(); } catch (error) { toast(error.message, true); } });
$('#projectList').addEventListener('click', async event => {
  const button = event.target.closest('button'); if (!button) return; const id = Number(button.dataset.projectId); const project = state.projects.find(item => item.id === id);
  if (button.classList.contains('project-config')) { if (!state.settings.ipregistry_api_key) state.settings = await api('/api/settings'); fillProjectConfig(id); }
  if (button.classList.contains('project-update')) { button.disabled = true; try { await api(`/api/projects/${id}/update`, { method: 'POST', body: '{}' }); toast('前台源码已更新'); } catch (error) { toast(error.message, true); } finally { button.disabled = false; } }
  if (button.classList.contains('project-cert')) { const domains = state.domains.filter(item => item.project_id === id); if (!domains.length) return toast('请先在配置中添加域名', true); const pending = domains.filter(item => item.certificate_status !== 'active'); if (!pending.length) return toast('全部域名均已启用 HTTPS'); button.disabled = true; const failures = []; let succeeded = 0; for (const domain of pending) { try { await api('/api/certificates', { method: 'POST', body: JSON.stringify({ domain: domain.domain }) }); succeeded++; } catch (error) { failures.push(`${domain.domain}: ${error.message}`); } } await loadFrontend(); if (failures.length) toast(`成功 ${succeeded} 个，失败 ${failures.length} 个：${failures.join('；')}`, true); else toast(`已为 ${succeeded} 个域名申请 HTTPS 证书`); }
  if (button.classList.contains('danger-link')) { if (!confirm(`确定删除“${project?.name || ''}”吗？服务器源码文件不会被删除。`)) return; try { await api(`/api/projects/${id}`, { method: 'DELETE' }); toast('源码记录已删除'); loadFrontend(); } catch (error) { toast(error.message, true); } }
});
$('#projectConfigForm').elements?.frontend_entry?.addEventListener('input', () => { const form = $('#projectConfigForm'); $('.summary-entry', form).textContent = '/' + ((form.elements.frontend_entry.value || '').trim().replace(/^\/+/, '') || 'logo.gif'); });
$('#projectList').addEventListener('click', async event => {
  const button = event.target.closest('.copy-address'); if (!button) return;
  try { await navigator.clipboard.writeText(button.dataset.address); toast('地址已复制'); } catch (_) { toast('当前浏览器不允许复制地址', true); }
});
$('#catalogList').addEventListener('click', async event => {
  const button = event.target.closest('.catalog-download'); if (!button || button.disabled) return; button.disabled = true; button.textContent = '下载中…';
  try { await api('/api/catalog/download', { method: 'POST', body: JSON.stringify({ source_id: button.dataset.sourceId }) }); toast('源码下载完成，已加入已下载'); loadFrontend(); document.querySelector('[data-tab="downloaded"]').click(); }
  catch (error) { toast(error.message, true); button.disabled = false; button.textContent = '下载源码'; }
});
$('#menuBtn').addEventListener('click', () => { $('.sidebar').classList.add('open'); $('#mobileBackdrop').classList.add('show'); }); $('#mobileBackdrop').addEventListener('click', () => { $('.sidebar').classList.remove('open'); $('#mobileBackdrop').classList.remove('show'); });
api('/api/auth/me').then(data => data.authenticated ? showApp(data.user) : showLogin()).catch(showLogin);

/* 页面顺序（无人值守跳转顺序）——前台配置第 2 步，只针对当前这一个前台 */
function appendPageOrderBlock(panel, projectId) {
  const wrap = document.createElement('div');
  wrap.className = 'field page-order-field';
  wrap.innerHTML = [
    '<label>页面顺序（点登录/下一步时按此顺序进入下一页）</label>',
    '<div class="page-order-hint">下面是当前这个前台的页面。勾选=启用，没勾选的不参与跳转；上下箭头调顺序，改完立即保存。</div>',
    '<div class="page-order-toolbar">',
    '  <span class="page-order-current"></span>',
    '  <button type="button" class="page-order-reload">刷新</button>',
    '  <span class="page-order-count"></span>',
    '</div>',
    '<div class="page-order-list"></div>'
  ].join('');
  panel.append(wrap);

  const list = wrap.querySelector('.page-order-list');
  const count = wrap.querySelector('.page-order-count');
  const current = wrap.querySelector('.page-order-current');
  let slug = '';
  const setProject = pid => {
    const project = ((state && state.projects) || []).find(item => item.id === Number(pid));
    slug = project ? project.slug : '';
    current.textContent = slug ? ('当前前台：' + (project.name || slug)) : '当前前台未登记';
  };
  setProject(projectId);
  // 事件是 form 派发的（fillProjectConfig 每次打开都发一次），而 panel 是 form 的
  // 子元素 —— 绑在 panel 上收不到（冒泡只往上走）。必须绑到 form 或更外层。
  const host = wrap.closest('form') || panel;
  host.addEventListener('pageorder-project', event => { setProject(event.detail); load(); });
  let pages = [];

  const bindThumbs = () => {
    list.querySelectorAll('.page-order-thumb').forEach(img => {
      img.addEventListener('error', () => { img.style.visibility = 'hidden'; });
    });
  };

  const render = () => {
    count.textContent = pages.length ? pages.length + ' 个页面' : '暂无页面';
    const enabledCount = pages.filter(page => page.enabled !== false).length;
    count.textContent += pages.length ? '（启用 ' + enabledCount + '）' : '';
    list.innerHTML = pages.length ? pages.map((page, index) => {
      const src = '/api/pages/preview?project=' + encodeURIComponent(slug) + '&file=' + encodeURIComponent(page.file);
      return [
        '<div class="page-order-row' + (page.enabled === false ? ' off' : '') + '" data-file="' + page.file + '">',
        '  <input type="checkbox" class="page-order-enabled" ' + (page.enabled === false ? '' : 'checked') + ' title="选用这个页面">',
        '  <span class="page-order-index">' + (index + 1) + '</span>',
        '  <img class="page-order-thumb" loading="lazy" alt="" data-full="' + src + '" src="' + src + '">',
        '  <div class="page-order-meta"><b>' + page.file + '</b><span>' + (page.title || '') + '</span></div>',
        '  <button type="button" class="page-order-up" title="上移">↑</button>',
        '  <button type="button" class="page-order-down" title="下移">↓</button>',
        '</div>'
      ].join('');
    }).join('') : '<p class="page-order-empty">这个前台暂时没有可列出的页面。</p>';
    bindThumbs();
  };

  const load = async () => {
    if (!slug) { pages = []; render(); return; }
    try {
      const res = await api('/api/pages?project=' + encodeURIComponent(slug));
      pages = res.pages || [];
    } catch (_) {
      pages = [];
    }
    render();
  };

  const save = async () => {
    if (!slug) return;
    await api('/api/pages/order', {
      method: 'POST',
      body: JSON.stringify({
        project: slug,
        order: pages.map(page => page.file),
        hidden: pages.filter(page => page.enabled === false).map(page => page.file)
      })
    });
    toast('页面顺序已保存');
  };

  const openLightbox = src => {
    const box = document.createElement('div');
    box.className = 'page-order-lightbox';
    box.innerHTML = '<img alt="">';
    box.querySelector('img').src = src;
    const close = () => box.remove();
    box.addEventListener('click', close);
    const onKey = event => { if (event.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
    document.addEventListener('keydown', onKey);
    (document.querySelector('dialog[open]') || document.body).append(box);
  };

  list.addEventListener('click', async event => {
    const row = event.target.closest('.page-order-row');
    if (!row) return;
    const index = pages.findIndex(page => page.file === row.dataset.file);
    if (index < 0) return;
    if (event.target.closest('.page-order-thumb')) {
      const full = event.target.closest('.page-order-thumb').dataset.full;
      if (full) openLightbox(full);
      return;
    }
    if (event.target.closest('.page-order-enabled')) {
      pages[index].enabled = event.target.checked;
    } else if (event.target.closest('.page-order-up') && index > 0) {
      [pages[index - 1], pages[index]] = [pages[index], pages[index - 1]];
    } else if (event.target.closest('.page-order-down') && index < pages.length - 1) {
      [pages[index + 1], pages[index]] = [pages[index], pages[index + 1]];
    } else {
      return;
    }
    render();
    try { await save(); } catch (error) { toast(error.message, true); }
  });

  wrap.querySelector('.page-order-reload').addEventListener('click', load);
  load();
}
