/*
 * 每日签到（Surge）：NodeSeek + V2EX + 纸片人 Emby
 * - http-request：浏览站点时自动保存登录 Cookie / 令牌和 UA（登录凭据变化才写入并通知）
 * - cron：依次签到所有站点，汇总成一条通知
 * argument：random=true（NodeSeek 随机鸡腿）/ false（固定 5 个）；site=nodeseek|v2ex|zpr 只签指定站点
 */
const DEFAULT_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const SITES = {
  nodeseek: {
    name: "NodeSeek",
    host: /(^|\.)nodeseek\.com$/,
    login: "session", // 判断已登录用的 Cookie 名
    ck: "nodeseek_cookie",
    ua: "nodeseek_ua",
    checkin: nodeseekCheckin,
  },
  v2ex: {
    name: "V2EX",
    host: /(^|\.)v2ex\.com$/,
    login: "A2",
    ck: "v2ex_cookie",
    ua: "v2ex_ua",
    checkin: v2exCheckin,
  },
  zpr: {
    name: "纸片人 Emby",
    host: /^zpr-emby-bot\.9521732\.xyz$/,
    bearer: true, // 登录凭据是请求头 Authorization: Bearer <token>，不是 Cookie
    ck: "zpr_token",
    ua: "zpr_ua",
    checkin: zprCheckin,
  },
};

/* ---------- 工具 ---------- */
function hdr(headers, name) {
  if (!headers) return "";
  const k = Object.keys(headers).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? headers[k] : "";
}
function cookieVal(ck, name) {
  const m = String(ck || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
  return m ? m[1] : "";
}
function args() {
  const o = {};
  String(typeof $argument === "string" ? $argument : "")
    .split("&").forEach((kv) => {
      const [k, v] = kv.split("=");
      if (k) o[k.trim()] = (v || "").trim();
    });
  return o;
}
function http(method, opts) {
  return new Promise((resolve) => {
    const fn = method === "POST" ? $httpClient.post : $httpClient.get;
    fn(opts, (err, resp, body) =>
      resolve({ err, status: resp ? resp.status || resp.statusCode : 0, body: body || "" })
    );
  });
}
const short = (s, n = 120) => String(s).replace(/\s+/g, " ").slice(0, n);

/* ---------- 抓 Cookie ---------- */
function capture() {
  const host = ($request.url.match(/^https?:\/\/([^/:]+)/) || [])[1] || "";
  const site = Object.values(SITES).find((s) => s.host.test(host));
  if (site && site.bearer) return captureBearer(site);
  const ck = hdr($request.headers, "Cookie");
  if (site && ck && cookieVal(ck, site.login)) {
    const old = $persistentStore.read(site.ck) || "";
    if (old !== ck) {
      $persistentStore.write(ck, site.ck);
      const ua = hdr($request.headers, "User-Agent");
      if (ua) $persistentStore.write(ua, site.ua);
      // 只有登录 Cookie 变了才通知，cf_clearance 之类刷新时静默更新
      if (cookieVal(old, site.login) !== cookieVal(ck, site.login)) {
        $notification.post(site.name, old ? "Cookie 已更新" : "Cookie 获取成功", "之后每天会自动签到");
      }
    }
  }
  $done({});
}

// 纸片人这类前端把登录令牌放在 Authorization 请求头里
function captureBearer(site) {
  const m = String(hdr($request.headers, "Authorization")).match(/^Bearer\s+(\S+)$/i);
  if (m) {
    const old = $persistentStore.read(site.ck) || "";
    if (old !== m[1]) {
      $persistentStore.write(m[1], site.ck);
      const ua = hdr($request.headers, "User-Agent");
      if (ua) $persistentStore.write(ua, site.ua);
      $notification.post(site.name, old ? "登录令牌已更新" : "登录令牌获取成功", "之后每天会自动签到");
    }
  }
  $done({});
}

/* ---------- 纸片人 Emby ---------- */
async function zprCheckin(token, ua) {
  const BASE = "https://zpr-emby-bot.9521732.xyz";
  const r = await http("POST", {
    url: `${BASE}/api/v1/economy/check-in`,
    timeout: 20,
    headers: {
      Authorization: `Bearer ${token}`, "User-Agent": ua, Origin: BASE, Referer: `${BASE}/dashboard`,
      Accept: "application/json, text/plain, */*", "Content-Type": "application/json",
    },
    body: "{}",
  });
  if (r.err) return { ok: false, title: "网络错误", msg: String(r.err) };
  console.log(`[纸片人] ${r.status} ${short(r.body, 300)}`);
  let obj = null;
  try { obj = JSON.parse(r.body); } catch (_) {}
  const code = obj && ((obj.error && obj.error.code) || obj.code);
  if (r.status >= 200 && r.status < 300 && obj && obj.paper_reward != null) {
    const note = { WEB_NOT_ACTIVATED: "（活力值因未激活暂未发放）", AP_PAUSED: "（活力值因封存暂停发放）" }[obj.ap_reason] || "";
    return { ok: true, title: "签到成功", msg: `+${obj.paper_reward} 软纸币，+${obj.ap_reward ?? 0} 活力值${note}` };
  }
  if (code === "ALREADY_CHECKED_IN") return { ok: true, title: "今天已签到", msg: "" };
  if (r.status === 401) return { ok: false, title: "登录令牌失效，请重新打开网站", msg: "" };
  const msg = (obj && ((obj.error && obj.error.message) || obj.message || obj.detail)) || short(r.body);
  return { ok: false, title: `签到失败（${r.status}${code ? " " + code : ""}）`, msg: String(msg) };
}

/* ---------- NodeSeek ---------- */
async function nodeseekCheckin(ck, ua) {
  const BASE = "https://www.nodeseek.com";
  const random = args().random !== "false";
  const r = await http("POST", {
    url: `${BASE}/api/attendance?random=${random}`,
    timeout: 20,
    headers: {
      Cookie: ck, "User-Agent": ua, Origin: BASE, Referer: `${BASE}/board`,
      Accept: "application/json, text/plain, */*", "Content-Type": "application/json",
    },
    body: "",
  });
  if (r.err) return { ok: false, title: "网络错误", msg: String(r.err) };
  console.log(`[NodeSeek] ${r.status} ${short(r.body, 300)}`);
  let obj = null, msg = "";
  try { obj = JSON.parse(r.body); msg = obj.message || ""; } catch (_) {}
  if (obj && obj.success) return { ok: true, title: "签到成功", msg: obj.current != null ? `${msg}，共 ${obj.current} 个` : msg };
  if (/已完成签到|重复|已经签到|今日已签/.test(msg)) return { ok: true, title: "今天已签到", msg };
  if (r.status === 401 || /登录|login|USER NOT FOUND/i.test(msg)) return { ok: false, title: "Cookie 失效，请重新打开网站登录", msg };
  if (r.status === 403) return { ok: false, title: "被 Cloudflare 拦截（403）", msg: "打开一次网站刷新 Cookie" };
  return { ok: false, title: `签到失败（${r.status}）`, msg: msg || short(r.body) };
}

/* ---------- V2EX ---------- */
async function v2exCheckin(ck, ua) {
  const BASE = "https://www.v2ex.com";
  const headers = { Cookie: ck, "User-Agent": ua, Referer: `${BASE}/mission/daily` };
  const days = (b) => ((b.match(/已连续登录\s*(\d+)\s*天/) || [])[1]);
  const daysMsg = (b) => (days(b) ? `已连续登录 ${days(b)} 天` : "");

  const page = await http("GET", { url: `${BASE}/mission/daily`, timeout: 20, headers });
  if (page.err) return { ok: false, title: "网络错误", msg: String(page.err) };
  console.log(`[V2EX] mission ${page.status} len=${page.body.length}`);
  if (/每日登录奖励已领取/.test(page.body)) return { ok: true, title: "今天已签到", msg: daysMsg(page.body) };
  if (page.status === 403) return { ok: false, title: "被拦截（403）", msg: "换个出口或打开一次网站" };

  const once = (page.body.match(/redeem\?once=(\d+)/) || [])[1];
  if (!once) {
    if (/\/signin|需要先登录|登录/.test(page.body)) return { ok: false, title: "Cookie 失效，请重新打开网站登录", msg: "" };
    return { ok: false, title: `没找到签到按钮（${page.status}）`, msg: short(page.body.replace(/<[^>]+>/g, " ")) };
  }

  const r = await http("GET", { url: `${BASE}/mission/daily/redeem?once=${once}`, timeout: 20, headers });
  if (r.err) return { ok: false, title: "网络错误", msg: String(r.err) };
  console.log(`[V2EX] redeem ${r.status} len=${r.body.length}`);
  // redeem 会 302 回 /mission/daily；以签到页状态为准再确认一次
  let body = r.body;
  if (!/每日登录奖励已领取|已成功领取/.test(body)) {
    body = (await http("GET", { url: `${BASE}/mission/daily`, timeout: 20, headers })).body;
  }
  if (/已成功领取|每日登录奖励已领取/.test(body)) {
    let coin = "";
    const bal = await http("GET", { url: `${BASE}/balance`, timeout: 20, headers });
    const m = bal.body.match(/\d{8}\s*的每日登录奖励\s*(\d+)\s*铜币/);
    if (m) coin = `获得 ${m[1]} 铜币`;
    return { ok: true, title: "签到成功", msg: [coin, daysMsg(body)].filter(Boolean).join("，") };
  }
  return { ok: false, title: `签到失败（${r.status}）`, msg: short(body.replace(/<[^>]+>/g, " ")) };
}

/* ---------- 签到入口 ---------- */
async function checkinAll() {
  const lines = [];
  let okCount = 0, total = 0;
  // argument site=nodeseek / v2ex / zpr 只签指定站点（各站重置时间不同，分开定时）；不传则全部签
  const only = String(args().site || "").toLowerCase().split(/[,|]/).filter(Boolean);
  const list = Object.entries(SITES).filter(([k]) => !only.length || only.includes(k)).map(([, s]) => s);
  for (const site of list) {
    const ck = $persistentStore.read(site.ck);
    if (!ck) { lines.push(`${site.name}：还没有${site.bearer ? "登录令牌" : " Cookie"}，先登录并打开一次网站`); continue; }
    total++;
    let res;
    try { res = await site.checkin(ck, $persistentStore.read(site.ua) || DEFAULT_UA); }
    catch (e) { res = { ok: false, title: "脚本异常", msg: String(e) }; }
    if (res.ok) okCount++;
    lines.push(`${res.ok ? "✅" : "❌"} ${site.name}：${res.title}${res.msg ? "｜" + res.msg : ""}`);
  }
  const sub = total ? `${okCount}/${total} 成功` : "没有可签到的站点";
  const title = list.length === 1 ? `${list[0].name} 签到` : "每日签到";
  $notification.post(title, list.length === 1 ? "" : sub, lines.join("\n"));
  console.log(lines.join("\n"));
  $done();
}

typeof $request !== "undefined" ? capture() : checkinAll();
