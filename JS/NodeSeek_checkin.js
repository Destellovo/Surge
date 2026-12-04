/*
 * NodeSeek 自动抓 Cookie + 每日签到（Surge）
 * - http-request：浏览 www.nodeseek.com 时自动保存 Cookie / UA（Cookie 变化才写入）
 * - cron：POST /api/attendance?random=true，结果用通知推送
 * argument：random=true（随机鸡腿）/ false（固定 5 个）
 */
const KEY_CK = "nodeseek_cookie";
const KEY_UA = "nodeseek_ua";
const BASE = "https://www.nodeseek.com";

function hdr(headers, name) {
  if (!headers) return "";
  const k = Object.keys(headers).find((x) => x.toLowerCase() === name.toLowerCase());
  return k ? headers[k] : "";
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

function capture() {
  const ck = hdr($request.headers, "Cookie");
  // 只在登录态（含 session）时保存
  if (ck && /(^|;\s*)session=/.test(ck)) {
    const old = $persistentStore.read(KEY_CK);
    if (old !== ck) {
      $persistentStore.write(ck, KEY_CK);
      const ua = hdr($request.headers, "User-Agent");
      if (ua) $persistentStore.write(ua, KEY_UA);
      $notification.post("NodeSeek", old ? "Cookie 已更新" : "Cookie 获取成功", "之后每天会自动签到");
    }
  }
  $done({});
}

function checkin() {
  const ck = $persistentStore.read(KEY_CK);
  if (!ck) {
    $notification.post("NodeSeek 签到", "还没有 Cookie", "先登录并打开一次 www.nodeseek.com");
    return $done();
  }
  const random = args().random !== "false";
  const req = {
    url: `${BASE}/api/attendance?random=${random}`,
    timeout: 20,
    headers: {
      Cookie: ck,
      "User-Agent":
        $persistentStore.read(KEY_UA) ||
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      Origin: BASE,
      Referer: `${BASE}/board`,
      Accept: "application/json, text/plain, */*",
      "Content-Type": "application/json",
    },
    body: "",
  };
  $httpClient.post(req, (err, resp, body) => {
    if (err) {
      $notification.post("NodeSeek 签到", "网络错误", String(err));
      return $done();
    }
    const status = resp.status || resp.statusCode;
    let msg = "";
    let obj = null;
    try { obj = JSON.parse(body); msg = obj.message || ""; } catch (_) {}
    console.log(`[NodeSeek] ${status} ${String(body).slice(0, 300)}`);

    let title;
    if (obj && obj.success) title = "签到成功";
    else if (/已完成签到|重复|已经签到|今日已签/.test(msg)) title = "今天已签到";
    else if (status === 401 || /登录|login|USER NOT FOUND/i.test(msg)) title = "Cookie 失效，请重新打开 NodeSeek 登录";
    else if (status === 403) title = "被 Cloudflare 拦截（403），打开一次网站刷新 Cookie";
    else title = `签到失败（${status}）`;

    $notification.post("NodeSeek 签到", title, msg || String(body).slice(0, 120));
    $done();
  });
}

typeof $request !== "undefined" ? capture() : checkin();
