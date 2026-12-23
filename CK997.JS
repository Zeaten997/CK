
/**
 * ============================================================
 * 京东数据包自动捕获及 JSON 生成脚本
 * 版本：V1.0
 * 平台：Quantumult X
 *
 * 功能：
 * 1. 监听 api.m.jd.com 请求
 * 2. 同时提取请求头和请求体
 * 3. 提取京东账号及设备参数
 * 4. 解码 tttparams 获取 GPS 信息
 * 5. 生成标准 JSON 数据
 * 6. 按 pt_pin 保存到 QuanX 持久化存储
 * 7. 输出 JSON 到脚本日志
 *
 * 本版本不上传任何数据。
 * ============================================================
 */

(function () {

    var PREFIX = "jd_capture_json_";
    var LOCK_PREFIX = "jd_capture_lock_";

    // ------------------------------
    // 基础工具
    // ------------------------------

    function log(msg) {
        console.log("[JD_CAPTURE] " + msg);
    }

    function decode(str) {
        try {
            return decodeURIComponent(str.replace(/\+/g, " "));
        } catch (e) {
            return str;
        }
    }

    function getHeader(headers, name) {
        if (!headers) return "";

        var target = name.toLowerCase();

        for (var k in headers) {
            if (k.toLowerCase() === target) {
                return String(headers[k] || "");
            }
        }

        return "";
    }

    function getCookieValue(cookie, name) {
        if (!cookie) return "";

        var reg = new RegExp(
            "(?:^|;\\s*)" + name + "=([^;]*)"
        );

        var match = cookie.match(reg);

        return match ? match[1] : "";
    }

    // ------------------------------
    // 解析 application/x-www-form-urlencoded
    // ------------------------------

    function parseForm(body) {
        var result = {};

        if (!body) return result;

        var parts = body.split("&");

        for (var i = 0; i < parts.length; i++) {
            var index = parts[i].indexOf("=");

            if (index < 0) continue;

            var key = decode(parts[i].substring(0, index));
            var value = decode(parts[i].substring(index + 1));

            result[key] = value;
        }

        return result;
    }

    // ------------------------------
    // 获取 URL 参数
    // ------------------------------

    function getURLParam(url, name) {
        if (!url) return "";

        var reg = new RegExp(
            "[?&]" + name + "=([^&#]*)"
        );

        var match = url.match(reg);

        return match ? decode(match[1]) : "";
    }

    // ------------------------------
    // tttparams Base64 JSON 解码
    // ------------------------------

    function decodeTTTParams(value) {

        if (!value) return null;

        // 去掉空白
        value = value.replace(/\s/g, "");

        // 尝试不同偏移量
        for (var offset = 0; offset <= 12; offset++) {

            try {

                var candidate = value.substring(offset);

                // 清除非 Base64 字符
                candidate = candidate.replace(
                    /[^A-Za-z0-9+/=_-]/g, ""
                );

                candidate = candidate
                    .replace(/-/g, "+")
                    .replace(/_/g, "/")
                    .replace(/=+$/, "");

                candidate += "=".repeat(
                    (4 - candidate.length % 4) % 4
                );

                var binary = atob(candidate);

                var decoded;

                try {
                    decoded = decodeURIComponent(
                        escape(binary)
                    );
                } catch (e) {
                    decoded = binary;
                }

                // 截取 JSON 对象
                var start = decoded.indexOf("{");
                var end = decoded.lastIndexOf("}");

                if (start < 0 || end <= start) continue;

                var jsonText = decoded.substring(
                    start,
                    end + 1
                );

                var obj = JSON.parse(jsonText);

                if (obj && typeof obj === "object") {
                    log("tttparams 解码成功，偏移量：" + offset);
                    return obj;
                }

            } catch (e) {
                // 继续尝试下一个偏移量
            }
        }

        log("tttparams 解码失败");

        return null;
    }

    // ------------------------------
    // 获取字段，优先请求体
    // ------------------------------

    function getField(form, ext, name) {

        if (form[name] !== undefined && form[name] !== "") {
            return form[name];
        }

        if (ext && ext[name] !== undefined && ext[name] !== "") {
            return ext[name];
        }

        return "";
    }

    // ------------------------------
    // 主程序
    // ------------------------------

    function main() {

        if (typeof $request === "undefined") {
            log("没有获取到请求对象");
            return;
        }

        var url = $request.url || "";

        // 只处理京东指定 API
        if (
            url.indexOf(
                "https://api.m.jd.com/api?functionId="
            ) !== 0
        ) {
            return;
        }

        var headers = $request.headers || {};

        var body = $request.body || "";

        // 获取请求头
        var cookie = getHeader(headers, "Cookie");

        var userAgent = getHeader(
            headers,
            "User-Agent"
        );

        var referer = getHeader(
            headers,
            "Referer"
        );

        // 提取 Cookie
        var ptKey = getCookieValue(
            cookie,
            "pt_key"
        );

        var ptPin = getCookieValue(
            cookie,
            "pt_pin"
        );

        if (!ptKey || !ptPin) {
            log("缺少 pt_key 或 pt_pin，跳过");
            return;
        }

        // 单账号 60 秒捕获锁
        var lockKey = LOCK_PREFIX + ptPin;

        var lastCapture = Number(
            $prefs.valueForKey(lockKey) || 0
        );

        if (Date.now() - lastCapture < 60000) {
            log("账号 " + ptPin + " 已捕获，跳过重复请求");
            return;
        }

        // 解析请求体
        var form = parseForm(body);

        // ext 是 JSON 字符串
        var ext = {};

        if (form.ext) {
            try {
                ext = JSON.parse(form.ext);
            } catch (e) {
                log("ext JSON 解析失败");
            }
        }

        // 解析 tttparams
        var tttparams = getURLParam(
            referer,
            "tttparams"
        );

        var gps = decodeTTTParams(tttparams);

        // 提取必填字段
        var uuid = getField(form, ext, "uuid");

        var eidToken = getField(
            form,
            ext,
            "x-api-eid-token"
        );

        var wgToken = getField(
            form,
            ext,
            "wg-sdk-token"
        );

        var dBrand = getField(
            form,
            ext,
            "d_brand"
        );

        var dModel = getField(
            form,
            ext,
            "d_model"
        );

        var osVersion = getField(
            form,
            ext,
            "osVersion"
        );

        var build = getField(
            form,
            ext,
            "build"
        );

        var clientVersion = getField(
            form,
            ext,
            "clientVersion"
        );

        // 检查必填字段
        var required = {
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
            wg_token: wgToken
        };

        var missing = [];

        for (var key in required) {
            if (
                required[key] === undefined ||
                required[key] === null ||
                String(required[key]) === ""
            ) {
                missing.push(key);
            }
        }

        if (missing.length > 0) {
            log("必填字段不完整：" + missing.join(","));
            return;
        }

        // ------------------------------
        // 生成标准 JSON
        // ------------------------------

        var data = {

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

            screen: getField(
                form, ext, "screen"
            ),

            client_version: clientVersion,

            partner: getField(
                form, ext, "partner"
            ),

            area: gps ? (gps.gps_area || "") : "",

            longitude: gps ? (gps.lng || "") : "",

            latitude: gps ? (gps.lat || "") : "",

            tttparams: "",

            network_type: getField(
                form, ext, "networkType"
            ),

            platform: getField(
                form, ext, "platform"
            ),

            lang: getField(
                form, ext, "lang"
            ),

            extra: "",

            verified: "",

            verified_at: "",

            pt_key_at: "",

            nickname: "",

            union_id: ""

        };

        // JSON 格式化
        var jsonString = JSON.stringify(
            data,
            null,
            2
        );

        // ------------------------------
        // 本地持久化保存
        // ------------------------------

        var storageKey = PREFIX + ptPin;

        var saveResult = $prefs.setValueForKey(
            jsonString,
            storageKey
        );

        if (!saveResult) {
            log("本地保存失败：" + ptPin);
            return;
        }

        // 成功后设置捕获锁
        $prefs.setValueForKey(
            String(Date.now()),
            lockKey
        );

        // ------------------------------
        // 输出结果
        // ------------------------------

        log("================================");

        log("京东数据捕获成功");

        log("账号：" + ptPin);

        log("文件名：" + ptPin + ".json");

        log("JSON 内容如下：");

        console.log(jsonString);

        log("================================");

        $notify(
            "京东数据捕获成功",
            ptPin + ".json",
            "必填字段完整，JSON 已保存到 QuanX 本地存储"
        );
    }

    try {

        main();

    } catch (e) {

        log("执行异常：" + e);

    }

    $done({});

})();
