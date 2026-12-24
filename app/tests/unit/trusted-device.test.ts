import { describe, expect, it } from "vitest";
import { DEVICE_COOKIE, deviceCookie, deviceLabel, readDeviceToken } from "@/server/trusted-device";

const TOKEN = "a".repeat(43);
const req = (cookie?: string) => new Request("http://localhost/", { headers: cookie ? { cookie } : {} });

describe("cookie perangkat tepercaya", () => {
  it("__Host-, Secure, HttpOnly, SameSite=Lax, 30 hari, path /, tanpa Domain", () => {
    expect(deviceCookie(TOKEN)).toBe(`__Host-ng_device=${TOKEN}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax`);
  });

  it("membaca token dari header Cookie; bentuk lain ditolak", () => {
    expect(readDeviceToken(req(`ng_session=x; ${DEVICE_COOKIE}=${TOKEN}`))).toBe(TOKEN);
    for (const c of [undefined, "ng_session=x", `${DEVICE_COOKIE}=`, `${DEVICE_COOKIE}=pendek`, `${DEVICE_COOKIE}=${TOKEN}%27`, `x${DEVICE_COOKIE}=${TOKEN}`]) expect(readDeviceToken(req(c))).toBeNull();
  });

  it("label ringkas dari user-agent, tanpa versi", () => {
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toBe("Edge · Windows");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")).toBe("Chrome · Android");
    expect(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("Safari · iOS");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox · macOS");
    expect(deviceLabel(null)).toBe("Browser lain · perangkat lain");
  });
});
