const ENDPOINT_KEY = "lexi-ai-endpoint";
const TOKEN_KEY = "lexi-ai-token";

export function getAIConfig() {
  try {
    return {
      endpoint: (localStorage.getItem(ENDPOINT_KEY) || "").trim().replace(/\/+$/, ""),
      token: localStorage.getItem(TOKEN_KEY) || ""
    };
  } catch {
    return { endpoint: "", token: "" };
  }
}

export function saveAIConfig({ endpoint, token }) {
  const normalized = String(endpoint || "").trim().replace(/\/+$/, "");
  const secret = String(token || "").trim();
  if (normalized) {
    const url = new URL(normalized);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      throw new Error("AI 服務網址必須使用 HTTPS。");
    }
    if (url.username || url.password || url.search || url.hash) {
      throw new Error("AI 服務網址不可包含帳號、密碼、查詢參數或片段。");
    }
    if (url.pathname !== "/") {
      throw new Error("請輸入 Worker 根網址，不要在網址後面加上路徑。");
    }
    localStorage.setItem(ENDPOINT_KEY, normalized);
  } else {
    localStorage.removeItem(ENDPOINT_KEY);
  }
  if (secret) localStorage.setItem(TOKEN_KEY, secret);
  else localStorage.removeItem(TOKEN_KEY);
  return getAIConfig();
}

function requireConfig() {
  const config = getAIConfig();
  if (!config.endpoint || !config.token) {
    throw new Error("請先到「設定 → AI 英文助理」設定服務網址與存取金鑰。");
  }
  return config;
}

async function request(path, options = {}) {
  const config = requireConfig();
  let response;
  try {
    response = await fetch(config.endpoint + path, {
      ...options,
      headers: {
        Accept: "application/json",
        Authorization: "Bearer " + config.token,
        ...(options.headers || {})
      }
    });
  } catch {
    throw new Error("無法連線 AI 服務，請檢查網址、網路或 Worker 部署狀態。");
  }
  let data;
  try { data = await response.json(); }
  catch { throw new Error("AI 服務回傳了無法讀取的資料。"); }
  if (!response.ok) {
    const messages = {
      401: "AI 存取金鑰不正確。",
      413: "輸入內容太長，請縮短後再試。",
      429: "AI 使用頻率已達限制，請稍後再試。",
      502: "AI 模型暫時無法回應，請稍後再試。"
    };
    throw new Error(data.error || messages[response.status] || ("AI 服務錯誤（" + response.status + "）。"));
  }
  return data;
}

export async function callLexiAI(task, payload = {}) {
  const data = await request("/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ task, ...payload })
  });
  if (!data.result || typeof data.result !== "object") throw new Error("AI 回傳格式不完整。");
  return data.result;
}

export async function testLexiAI() {
  const data = await request("/health", { method: "GET" });
  if (!data.ok || !data.configured) throw new Error("Worker 已連線，但尚未設定 OpenAI API 金鑰。");
  return data;
}
