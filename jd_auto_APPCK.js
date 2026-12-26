/**
 * ============================================================
 * 京东数据自动捕获 + 呆呆面板 JSON 上传 + JD_COOKIE 同步
 *
 * 版本：V1.09
 * 平台：Quantumult X
 *
 * 变更说明：
 * 1. 移除 GET /api/scripts/content 读取远端旧 JSON 及新旧合并逻辑
 * 2. 新增 CONFIG.MANUAL_FIELDS 手动抓取字段配置区（支持多账号换行）
 * 3. 严格限定仅对固定 27 个 JSON 字段赋值，自动抓取优先于手动赋值
 * 4. 日志输出对 JD_COOKIE 中的 pt_key 做脱敏处理
 *
 * 正式文件名：<pt_pin><FILE_SUFFIX>.json
 * ============================================================
 */

// ============================================================
// 一、用户配置
// ============================================================

const CONFIG = {

    // 呆呆面板地址，最后不带 /
    DD_URL: "",

    // 填写自己的真实凭证
    APP_KEY: "",
    APP_SECRET: "",

    // JSON 上传目录
    UPLOAD_DIR: "addasx233_JDOOOK/cache/accounts",

    FILE_SUFFIX: "",

    NOTIFY: true,

    // 手动抓取字段配置区：
    // - 不同账号用换行区分
    // - 必须包含 pt_pin= 用于匹配账号（pt_pin 本身仅作匹配，不参与覆盖赋值）
    // - 仅对固定 27 个 JSON 字段生效，优先级低于自动抓取结果
    // - 示例：pt_pin=zeaten,uuid=xxx,union_id=
    MANUAL_FIELDS: `
`

};

// ============================================================
// 二、常量
// ============================================================

const PREFIX = "jd_capture_json_";
const PROCESS_PREFIX = "jd_capture_processing_";

const PROCESS_LOCK_TTL = 120 * 1000;

const TOKEN_KEY = "jd_dd_access_token";
const TOKEN_EXPIRE_KEY = "jd_dd_access_token_expire";

const TOKEN_BUFFER = 5 * 60 * 1000;

// 固定的 27 个 JSON 字段
// 不允许增加或减少
const JSON_FIELDS = [
    "pt_key",
    "pt_pin",
    "user_agent",
    "uuid",
    "openudid",
    "eid_token",
    "wg_token",
    "d_brand",
    "d_model",
    "os_version",
    "build",
    "screen",
    "client_version",
    "partner",
    "area",
    "longitude",
    "latitude",
    "tttparams",
    "network_type",
    "platform",
    "lang",
    "extra",
    "verified",
    "verified_at",
    "pt_key_at",
    "nickname",
    "union_id"
];

const JSON_FIELD_SET = {};
for (let i = 0; i < JSON_FIELDS.length; i++) {
    JSON_FIELD_SET[JSON_FIELDS[i]] = true;
}

// ============================================================
// 三、基础工具
// ============================================================

function log(msg) {
    console.log("[JD_CAPTURE] " + msg);
}

function notify(title, subtitle, message) {

    if (CONFIG.NOTIFY) {
        $notify(title, subtitle, message);
    }

}

function decode(str) {

    try {

        return decodeURIComponent(
            String(str).replace(/\+/g, " ")
        );

    } catch (e) {

        return str;

    }

}

function parseJSON(str) {

    try {

        return JSON.parse(str);

    } catch (e) {

        return null;

    }

}

function getHeader(headers, name) {

    if (!headers) return "";

    const target = name.toLowerCase();

    for (const k in headers) {

        if (k.toLowerCase() === target) {

            return String(headers[k] || "");

        }

    }

    return "";

}

function getCookieValue(cookie, name) {

    if (!cookie) return "";

    const reg = new RegExp(
        "(?:^|;\\s*)" + name + "=([^;]*)"
    );

    const match = cookie.match(reg);

    return match ? match[1] : "";

}

// 判断字段是否有实际内容
function hasValue(value) {

    return (
        value !== undefined &&
        value !== null &&
        String(value).trim() !== ""
    );

}

// 日志脱敏：隐藏 pt_key 明文
function maskCookieInText(text) {

    if (!text) return "";

    return String(text).replace(
        /pt_key=[^; "\r\n]+/gi,
        "pt_key=***"
    );

}

// ============================================================
// 四、解析手动字段配置
// ============================================================

function parseManualFields(rawConfig, targetPtPin) {

    const result = {};

    const pin = String(targetPtPin || "").trim();

    if (!rawConfig || !pin) {
        return result;
    }

    const lines = String(rawConfig).split(/\r?\n/);

    let matchedLines = 0;

    for (let i = 0; i < lines.length; i++) {

        const line = lines[i].trim();

        if (!line || line.startsWith("#") || line.startsWith("//")) {
            continue;
        }

        const parts = line.split(/,(?=\s*[A-Za-z_]\w*\s*=)/);
        const entry = {};
        let hasPinKey = false;

        for (let j = 0; j < parts.length; j++) {

            const seg = parts[j].trim();

            if (!seg) continue;

            const eqIdx = seg.indexOf("=");

            if (eqIdx <= 0) continue;

            const key = seg.substring(0, eqIdx).trim();
            const val = seg.substring(eqIdx + 1).trim().replace(/,+$/, "");

            if (key === "pt_pin") {
                hasPinKey = true;
            }

            entry[key] = val;

        }

        // 必须包含 pt_pin= 且精确匹配当前账号
        if (!hasPinKey || entry.pt_pin !== pin) {
            continue;
        }

        matchedLines++;

        for (const key in entry) {

            if (key === "pt_pin") continue;

            if (!JSON_FIELD_SET[key]) continue;

            if (hasValue(entry[key])) {
                result[key] = entry[key];
            }

        }

    }

    log(
        "账号 " +
        pin +
        " 手动配置匹配行数：" +
        matchedLines +
        "，有效字段数：" +
        Object.keys(result).length
    );

    return result;

}

// ============================================================
// 五、解析请求体
// ============================================================

function parseForm(body) {

    const result = {};

    if (!body) return result;

    const parts = body.split("&");

    for (let i = 0; i < parts.length; i++) {

        const index = parts[i].indexOf("=");

        if (index < 0) continue;

        const key = decode(
            parts[i].substring(0, index)
        );

        const value = decode(
            parts[i].substring(index + 1)
        );

        result[key] = value;

    }

    return result;

}

// ============================================================
// 六、解析 URL 参数
// ============================================================

function getURLParam(url, name) {

    if (!url) return "";

    const reg = new RegExp(
        "[?&]" + name + "=([^&#]*)"
    );

    const match = url.match(reg);

    return match ? decode(match[1]) : "";

}

// ============================================================
// 七、tttparams Base64 解码
// ============================================================

function decodeTTTParams(value) {

    if (!value) return null;

    try {

        let source = String(value);

        try {

            source = decodeURIComponent(source);

        } catch (e) {}

        source = source
            .replace(/[\r\n\t\s]/g, "")
            .replace(/^tttparams=/i, "");

        if (!source) return null;

        function base64Decode(input) {

            let str = input.replace(
                /[^A-Za-z0-9+/=_-]/g,
                ""
            );

            str = str
                .replace(/-/g, "+")
                .replace(/_/g, "/");

            str = str.replace(/=+$/, "");

            if (str.length % 4 === 1) {

                str = str.substring(
                    0,
                    str.length - 1
                );

            }

            str += "=".repeat(
                (4 - str.length % 4) % 4
            );

            if (!str) return null;

            try {

                const binary = atob(str);

                try {

                    return decodeURIComponent(
                        escape(binary)
                    );

                } catch (e) {

                    return binary;

                }

            } catch (e) {

                return null;

            }

        }

        function parseCompleteJSON(text) {

            if (!text) return null;

            const start = text.indexOf("{");

            if (start < 0) return null;

            const end = text.lastIndexOf("}");

            if (end <= start) return null;

            const jsonText = text.substring(
                start,
                end + 1
            );

            try {

                const obj = JSON.parse(jsonText);

                if (
                    obj &&
                    typeof obj === "object" &&
                    !Array.isArray(obj)
                ) {

                    return obj;

                }

            } catch (e) {}

            return null;

        }

        function recoverJSON(text) {

            if (!text) return null;

            const start = text.indexOf("{");

            if (start < 0) return null;

            const jsonText = text.substring(start);

            const complete = parseCompleteJSON(
                jsonText
            );

            if (complete) return complete;

            const positions = [];

            for (
                let i = 0;
                i < jsonText.length;
                i++
            ) {

                if (jsonText.charAt(i) === ",") {

                    positions.push(i);

                }

            }

            for (
                let i = positions.length - 1;
                i >= 0;
                i--
            ) {

                const position = positions[i];

                const candidate =
                    jsonText.substring(0, position) +
                    "}";

                try {

                    const obj = JSON.parse(candidate);

                    if (
                        obj &&
                        typeof obj === "object" &&
                        !Array.isArray(obj)
                    ) {

                        log(
                            "JSON 尾部损坏，已恢复前面的完整字段"
                        );

                        return obj;

                    }

                } catch (e) {}

            }

            return null;

        }

        function getScore(obj) {

            if (
                !obj ||
                typeof obj !== "object"
            ) {

                return 0;

            }

            let score = 0;

            const keys = [
                "gps_area",
                "gLng",
                "gLat",
                "lng",
                "lat",
                "posLng",
                "posLat",
                "lbsLng",
                "lbsLat",
                "model",
                "os",
                "orient",
                "addressId"
            ];

            for (let i = 0; i < keys.length; i++) {

                const value = obj[keys[i]];

                if (
                    value !== undefined &&
                    value !== null &&
                    String(value) !== ""
                ) {

                    score += 10;

                }

            }

            if (obj.gLng && obj.gLat) {
                score += 30;
            }

            if (obj.gps_area) {
                score += 30;
            }

            return score;

        }

        let bestResult = null;
        let bestScore = 0;
        let bestOffset = -1;

        const maxOffset = Math.min(
            64,
            source.length - 1
        );

        for (
            let offset = 0;
            offset <= maxOffset;
            offset++
        ) {

            const candidate = source.substring(
                offset
            );

            const decoded = base64Decode(
                candidate
            );

            if (!decoded) continue;

            let obj = parseCompleteJSON(
                decoded
            );

            let recovered = false;

            if (!obj) {

                obj = recoverJSON(decoded);

                recovered = !!obj;

            }

            if (!obj) continue;

            const score = getScore(obj);

            if (score < 10) continue;

            if (score > bestScore) {

                bestScore = score;
                bestResult = obj;
                bestOffset = offset;
                bestResult._decode_recovered = recovered;

            }

            if (score >= 110) {
                break;
            }

        }

        if (bestResult) {

            log("tttparams Base64 解码成功");
            log("干扰前缀长度：" + bestOffset);
            log("解码质量评分：" + bestScore);

            if (bestResult._decode_recovered) {
                log("注意：JSON 尾部存在损坏，已进行字段恢复");
                delete bestResult._decode_recovered;
            } else {
                log("JSON 完整性检查通过");
            }

            log("GPS 区域：" + (bestResult.gps_area || "无"));
            log("经度：" + (bestResult.lng || bestResult.gLng || "无"));
            log("纬度：" + (bestResult.lat || bestResult.gLat || "无"));

            return bestResult;

        }

        log("tttparams 解码失败：没有找到有效 JSON");
        return null;

    } catch (e) {

        log("tttparams 解码异常：" + String(e));
        return null;

    }

}

// ============================================================
// 八、字段读取与合并（自动优先，手动兜底）
// ============================================================

function getField(form, ext, name) {

    if (
        form[name] !== undefined &&
        form[name] !== ""
    ) {

        return form[name];

    }

    if (
        ext &&
        ext[name] !== undefined &&
        ext[name] !== ""
    ) {

        return ext[name];

    }

    return "";

}

function buildFinalJsonData(capturedData, manualFields) {

    const merged = {};
    let autoCount = 0;
    let manualFallbackCount = 0;

    for (let i = 0; i < JSON_FIELDS.length; i++) {

        const key = JSON_FIELDS[i];
        const autoVal = capturedData ? capturedData[key] : "";
        const manualVal = manualFields ? manualFields[key] : "";

        if (hasValue(autoVal)) {
            merged[key] = autoVal;
            autoCount++;
        } else if (hasValue(manualVal)) {
            merged[key] = manualVal;
            manualFallbackCount++;
        } else {
            merged[key] = "";
        }

    }

    const finalKeys = Object.keys(merged);
    if (finalKeys.length !== JSON_FIELDS.length) {
        throw new Error("JSON 字段数量异常：不是 27 个");
    }

    for (let i = 0; i < JSON_FIELDS.length; i++) {
        if (finalKeys[i] !== JSON_FIELDS[i]) {
            throw new Error("JSON 字段顺序异常：不符合固定 27 字段定义");
        }
    }

    log(
        "JSON 构建完成（自动抓取：" +
        autoCount +
        "，手动兜底：" +
        manualFallbackCount +
        "）"
    );

    return merged;

}

// ============================================================
// 九、读取 HTTP 响应
// ============================================================

function readResponse(response) {

    const status = Number(
        response.statusCode || 0
    );

    const body = response.body || "";

    return {
        status: status,
        body: body,
        json: parseJSON(body)
    };

}

// ============================================================
// 十、获取 Open API Token
// ============================================================

async function getToken(force) {

    const now = Date.now();

    const cachedToken = $prefs.valueForKey(
        TOKEN_KEY
    );

    const cachedExpire = Number(
        $prefs.valueForKey(TOKEN_EXPIRE_KEY) || 0
    );

    if (
        !force &&
        cachedToken &&
        cachedExpire > now + TOKEN_BUFFER
    ) {

        log("使用缓存 Token");
        return cachedToken;

    }

    log("正在获取呆呆面板 Token");

    const response = await $task.fetch({

        url: CONFIG.DD_URL + "/api/open-api/token",

        method: "POST",

        headers: {
            "Content-Type": "application/json"
        },

        body: JSON.stringify({
            app_key: CONFIG.APP_KEY,
            app_secret: CONFIG.APP_SECRET
        })

    });

    const result = readResponse(response);

    if (result.status < 200 || result.status >= 300) {
        throw new Error(
            "Token 获取失败，HTTP " +
            result.status +
            "，响应：" +
            maskCookieInText(result.body.substring(0, 500))
        );
    }

    const data = result.json;

    if (!data) {
        throw new Error("Token 接口返回的不是有效 JSON");
    }

    const token =
        data.access_token ||
        data.token ||
        (
            data.data &&
            (
                data.data.access_token ||
                data.data.token
            )
        );

    if (!token) {
        throw new Error(
            "Token 响应中没有 access_token：" +
            maskCookieInText(result.body.substring(0, 500))
        );
    }

    const expiresIn = Number(
        data.expires_in ||
        (data.data && data.data.expires_in) ||
        86400
    );

    const expireAt = now + expiresIn * 1000;

    $prefs.setValueForKey(token, TOKEN_KEY);
    $prefs.setValueForKey(String(expireAt), TOKEN_EXPIRE_KEY);

    log("Token 获取成功");
    log("Token 有效期：" + expiresIn + " 秒");

    return token;

}

// ============================================================
// 十一、构造 multipart/form-data
// ============================================================

function buildMultipart(filename, jsonString) {

    const boundary =
        "----QuanXJD" +
        Date.now().toString(16) +
        Math.random().toString(16).substring(2);

    let body = "";

    body += "--" + boundary + "\r\n";
    body +=
        'Content-Disposition: form-data; name="file"; filename="' +
        filename +
        '"\r\n';
    body += "Content-Type: application/json; charset=utf-8\r\n";
    body += "\r\n";
    body += jsonString;
    body += "\r\n";
    body += "--" + boundary + "\r\n";
    body += 'Content-Disposition: form-data; name="dir"\r\n';
    body += "\r\n";
    body += CONFIG.UPLOAD_DIR;
    body += "\r\n";
    body += "--" + boundary + "--\r\n";

    return {
        boundary: boundary,
        body: body
    };

}

// ============================================================
// 十二、上传 JSON 文件
// ============================================================

async function uploadFile(filename, jsonString, token) {

    const multipart = buildMultipart(filename, jsonString);

    log("正在上传文件：" + filename);
    log("上传目录：" + CONFIG.UPLOAD_DIR);

    const response = await $task.fetch({

        url: CONFIG.DD_URL + "/api/scripts/upload",

        method: "POST",

        headers: {
            "Authorization": "Bearer " + token,
            "Content-Type": "multipart/form-data; boundary=" + multipart.boundary,
            "Accept": "application/json"
        },

        body: multipart.body

    });

    return readResponse(response);

}

// ============================================================
// 十三、上传处理及 Token 失效重试
// ============================================================

async function uploadWithRetry(filename, jsonString) {

    let token = await getToken(false);
    let result = await uploadFile(filename, jsonString, token);

    if (result.status === 401 || result.status === 403) {

        log("Token 可能失效，重新获取");
        $prefs.setValueForKey("", TOKEN_KEY);
        $prefs.setValueForKey("0", TOKEN_EXPIRE_KEY);

        token = await getToken(true);
        result = await uploadFile(filename, jsonString, token);

    }

    if (result.status < 200 || result.status >= 300) {
        throw new Error(
            "文件上传失败，HTTP " +
            result.status +
            "，响应：" +
            maskCookieInText(result.body.substring(0, 800))
        );
    }

    if (result.json && result.json.success === false) {
        throw new Error(
            "面板返回上传失败：" +
            maskCookieInText(result.body.substring(0, 800))
        );
    }

    return result;

}

// ============================================================
// 十四、环境变量 API
// ============================================================

async function envApiRequest(path, method, body) {

    let token = await getToken(false);

    async function send(currentToken) {

        const options = {
            url: CONFIG.DD_URL + "/api" + path,
            method: method,
            headers: {
                "Authorization": "Bearer " + currentToken,
                "Accept": "application/json"
            }
        };

        if (body !== undefined && body !== null) {
            options.headers["Content-Type"] = "application/json";
            options.body = JSON.stringify(body);
        }

        const response = await $task.fetch(options);
        return readResponse(response);

    }

    let result = await send(token);

    if (result.status === 401 || result.status === 403) {

        log("环境变量 API Token 失效，重新获取");
        $prefs.setValueForKey("", TOKEN_KEY);
        $prefs.setValueForKey("0", TOKEN_EXPIRE_KEY);

        token = await getToken(true);
        result = await send(token);

    }

    if (result.status < 200 || result.status >= 300) {
        throw new Error(
            method + " " + path +
            " 失败，HTTP " +
            result.status +
            "，响应：" +
            maskCookieInText(result.body.substring(0, 800))
        );
    }

    return result;

}

// ============================================================
// 十五、提取环境变量列表
// ============================================================

function extractEnvList(json) {

    if (!json) return null;

    if (Array.isArray(json.data)) {
        return json.data;
    }

    if (json.data && Array.isArray(json.data.data)) {
        return json.data.data;
    }

    if (Array.isArray(json.envs)) {
        return json.envs;
    }

    return null;

}

// ============================================================
// 十六、查询当前账号 JD_COOKIE
// ============================================================

async function findJDCookie(ptPin) {

    log("正在查询面板当前 JD_COOKIE");

    const result = await envApiRequest(
        "/envs?names=JD_COOKIE&all=true",
        "GET"
    );

    log("环境变量查询 HTTP：" + result.status);

    const envList = extractEnvList(result.json);

    if (!envList) {
        throw new Error(
            "环境变量查询响应结构异常：" +
            maskCookieInText(result.body.substring(0, 1500))
        );
    }

    log("查询到 JD_COOKIE 数量：" + envList.length);

    const matched = envList.filter(function(item) {
        return item &&
            String(item.name || "").trim() === "JD_COOKIE" &&
            String(item.remarks || "").trim() === ptPin;
    });

    log("当前账号匹配数量：" + matched.length);

    if (matched.length > 1) {
        throw new Error("发现多个相同 pt_pin 的 JD_COOKIE，停止操作");
    }

    if (matched.length === 0) {
        return {
            exists: false,
            env: null,
            currentPtKey: ""
        };
    }

    const env = matched[0];

    if (env.id === undefined || env.id === null) {
        throw new Error("匹配到 JD_COOKIE，但记录缺少 ID");
    }

    const currentPtKey = getCookieValue(
        String(env.value || ""),
        "pt_key"
    );

    if (!currentPtKey) {
        log("警告：面板现有 Cookie 中没有解析到 pt_key");
    }

    return {
        exists: true,
        env: env,
        currentPtKey: currentPtKey
    };

}

// ============================================================
// 十七、比较新旧 pt_key
// ============================================================

async function checkPtKeyChanged(data) {

    const ptPin = String(data.pt_pin || "").trim();
    const newPtKey = String(data.pt_key || "").trim();

    if (!ptPin || !newPtKey) {
        throw new Error("新捕获数据缺少 pt_pin 或 pt_key");
    }

    const current = await findJDCookie(ptPin);

    if (!current.exists) {
        log("面板中不存在该账号，判定为首次捕获");
        return {
            changed: true,
            firstTime: true,
            env: null
        };
    }

    if (current.currentPtKey === newPtKey) {
        log("新旧 pt_key 相同");
        log("无需更新，静默跳过");
        return {
            changed: false,
            firstTime: false,
            env: current.env
        };
    }

    log("检测到 pt_key 已变化");
    log("需要更新 JSON 和 JD_COOKIE");

    return {
        changed: true,
        firstTime: false,
        env: current.env
    };

}

// ============================================================
// 十八、同步 JD_COOKIE
// ============================================================

async function syncJDCookie(jsonData, currentEnv) {

    const ptKey = String(jsonData.pt_key || "").trim();
    const ptPin = String(jsonData.pt_pin || "").trim();

    if (!ptKey || !ptPin) {
        throw new Error("JSON 中缺少 pt_key 或 pt_pin");
    }

    const cookieValue = "pt_key=" + ptKey + ";pt_pin=" + ptPin + ";";

    // 已存在：更新
    if (currentEnv) {

        const envId = String(currentEnv.id);

        log("准备更新 JD_COOKIE ID：" + envId);

        const updateResult = await envApiRequest(
            "/envs/" + encodeURIComponent(envId),
            "PUT",
            {
                value: cookieValue,
                remarks: ptPin
            }
        );

        log("更新接口 HTTP：" + updateResult.status);

        const isDisabled =
            currentEnv.enabled === false ||
            currentEnv.enabled === 0 ||
            currentEnv.enabled === "false";

        if (isDisabled) {

            const enableResult = await envApiRequest(
                "/envs/" + encodeURIComponent(envId) + "/enable",
                "PUT"
            );

            log("启用接口 HTTP：" + enableResult.status);

        }

        // 更新后复查
        const verifyResult = await envApiRequest(
            "/envs?names=JD_COOKIE&all=true",
            "GET"
        );

        const verifyList = extractEnvList(verifyResult.json);

        if (!verifyList) {
            throw new Error("更新后复查失败：环境变量响应结构异常");
        }

        const verified = verifyList.filter(function(item) {
            return item &&
                String(item.name || "").trim() === "JD_COOKIE" &&
                String(item.remarks || "").trim() === ptPin;
        });

        if (verified.length !== 1) {
            throw new Error("更新后复查失败：没有找到唯一账号记录");
        }

        if (String(verified[0].value || "") !== cookieValue) {
            throw new Error("更新后复查发现 Cookie 值仍不一致");
        }

        log("JD_COOKIE 更新复查成功");

        return {
            action: "updated",
            message: isDisabled ? "已更新并自动启用" : "已更新"
        };

    }

    // 不存在：创建
    log("准备创建新的 JD_COOKIE");

    const createResult = await envApiRequest(
        "/envs",
        "POST",
        {
            name: "JD_COOKIE",
            value: cookieValue,
            remarks: ptPin
        }
    );

    log("创建接口 HTTP：" + createResult.status);

    return {
        action: "created",
        message: "已创建"
    };

}

// ============================================================
// 十九、主程序
// ============================================================

async function main() {

    if (typeof $request === "undefined") {
        log("没有获取到请求对象");
        return;
    }

    if (
        !CONFIG.APP_KEY ||
        !CONFIG.APP_SECRET ||
        CONFIG.APP_KEY === "APP_KEY" ||
        CONFIG.APP_SECRET === "APP_SECRET"
    ) {
        log("请先填写呆呆面板 App Key 和 App Secret");
        return;
    }

    const url = $request.url || "";

    if (url.indexOf("https://api.m.jd.com/api?functionId=") !== 0) {
        return;
    }

    const headers = $request.headers || {};
    const body = $request.body || "";

    const cookie = getHeader(headers, "Cookie");
    const userAgent = getHeader(headers, "User-Agent");
    const referer = getHeader(headers, "Referer");

    const ptKey = getCookieValue(cookie, "pt_key");
    const ptPin = getCookieValue(cookie, "pt_pin");

    if (!ptKey || !ptPin) {
        log("缺少 pt_key 或 pt_pin，跳过");
        return;
    }

    const form = parseForm(body);
    let ext = {};
    if (form.ext) {
        ext = parseJSON(form.ext) || {};
    }

    const tttparams = getURLParam(referer, "tttparams");
    const gps = decodeTTTParams(tttparams);

    const uuid = getField(form, ext, "uuid");
    const eidToken = getField(form, ext, "x-api-eid-token");
    const wgToken = getField(form, ext, "wg-sdk-token");
    const dBrand = getField(form, ext, "d_brand");
    const dModel = getField(form, ext, "d_model");
    const osVersion = getField(form, ext, "osVersion");
    const build = getField(form, ext, "build");
    const clientVersion = getField(form, ext, "clientVersion");

    const area = gps ? (gps.gps_area || "") : "";
    const longitude = gps ? (gps.lng || gps.gLng || "") : "";
    const latitude = gps ? (gps.lat || gps.gLat || "") : "";

    const required = {
        pt_key: ptKey,
        pt_pin: ptPin,
        user_agent: userAgent,
        uuid: uuid,
        eid_token: eidToken,
        d_brand: dBrand,
        d_model: dModel,
        os_version: osVersion,
        build: build,
        client_version: clientVersion,
        wg_token: wgToken,
        area: area,
        longitude: longitude,
        latitude: latitude
    };

    const missing = [];
    for (const key in required) {
        if (!hasValue(required[key])) {
            missing.push(key);
        }
    }

    if (missing.length > 0) {
        log("必填字段不完整：" + missing.join(","));
        log("本次停止处理，不上传文件");
        return;
    }

    log("本次捕获必填字段检查通过");

    const capturedData = {
        pt_key: ptKey,
        pt_pin: ptPin,
        user_agent: userAgent,
        uuid: uuid,
        openudid: uuid,
        eid_token: eidToken,
        wg_token: wgToken,
        d_brand: dBrand,
        d_model: dModel,
        os_version: osVersion,
        build: build,
        screen: getField(form, ext, "screen"),
        client_version: clientVersion,
        partner: getField(form, ext, "partner"),
        area: area,
        longitude: longitude,
        latitude: latitude,
        tttparams: "",
        network_type: getField(form, ext, "networkType"),
        platform: getField(form, ext, "platform"),
        lang: getField(form, ext, "lang"),
        extra: "",
        verified: "",
        verified_at: "",
        pt_key_at: "",
        nickname: "",
        union_id: ""
    };

    const processKey = PROCESS_PREFIX + ptPin;
    const processingTime = Number($prefs.valueForKey(processKey) || 0);

    if (processingTime > 0 && Date.now() - processingTime < PROCESS_LOCK_TTL) {
        log("账号 " + ptPin + " 正在处理中，跳过并发请求");
        return;
    }

    $prefs.setValueForKey(String(Date.now()), processKey);

    try {

        log("================================");
        log("开始处理账号：" + ptPin);

        // 1. 查询当前 JD_COOKIE 并比较 pt_key
        const checkResult = await checkPtKeyChanged(capturedData);

        if (!checkResult.changed) {
            log("================================");
            log("账号：" + ptPin);
            log("pt_key 未发生变化，静默结束");
            return;
        }

        // 2. 解析当前账号的手动字段（仅 27 字段，自动优先）
        const manualFields = parseManualFields(CONFIG.MANUAL_FIELDS, ptPin);
        const finalData = buildFinalJsonData(capturedData, manualFields);

        // 3. 文件名
        const safePin = ptPin.replace(/[\\/:*?"<>|]/g, "_");
        const filename = safePin + CONFIG.FILE_SUFFIX + ".json";

        // 4. 序列化 JSON
        const jsonString = JSON.stringify(finalData, null, 2);
        log("最终 JSON 字段数量：" + Object.keys(finalData).length);

        // 5. 保存本地 JSON
        const storageKey = PREFIX + ptPin;
        const saveResult = $prefs.setValueForKey(jsonString, storageKey);
        if (!saveResult) {
            throw new Error("本地 JSON 保存失败");
        }
        log("本地 JSON 保存成功");

        // 6. 上传 JSON
        const uploadResult = await uploadWithRetry(filename, jsonString);
        log("面板返回 HTTP：" + uploadResult.status);
        log("面板返回内容：" + maskCookieInText(uploadResult.body.substring(0, 1000)));
        log("JSON 上传成功：" + filename);

        // 7. 同步 JD_COOKIE
        const syncResult = await syncJDCookie(finalData, checkResult.env);
        log("JD_COOKIE：" + syncResult.message);

        // 8. 通知
        const actionText = checkResult.firstTime ? "首次捕获" : "pt_key 已变化";
        notify(
            "京东数据更新完成",
            ptPin,
            actionText +
            "\nJSON：已合并手动配置并上传 " + filename +
            "\n字段数量：27" +
            "\nJD_COOKIE：" + syncResult.message
        );

        log("================================");
        log("本次处理全部完成");

    } catch (e) {

        log("================================");
        log("处理失败：" + String(e));
        notify("京东数据处理失败", ptPin, String(e));
        log("================================");

    } finally {

        $prefs.setValueForKey("", processKey);
        log("账号 " + ptPin + " 处理锁已释放");

    }

}

// ============================================================
// 二十、执行入口
// ============================================================

(async function () {

    try {
        await main();
    } catch (e) {
        log("脚本执行异常：" + String(e));
    }

    $done({});

})();
