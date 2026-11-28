import { describe, expect, it } from "vitest";
import { DnsError, UnsafeDestinationError, isPublicIp, resolvePublicAddresses, validateUrlShape } from "@/agents/website-auditor/ssrf";

describe("SSRF : adresses IP", () => {
  it.each([
    "127.0.0.1", "127.255.255.254", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.255",
    "169.254.169.254", "169.254.0.1", "0.0.0.0", "0.1.2.3", "100.64.0.1", "100.127.255.255", "224.0.0.1", "239.255.255.255",
    "240.0.0.1", "255.255.255.255", "198.18.0.1", "198.19.255.255", "192.0.2.1", "198.51.100.7", "203.0.113.9", "192.0.0.8",
  ])("refuse l'IPv4 %s", (ip) => {
    expect(isPublicIp(ip)).toBe(false);
  });

  it.each(["8.8.8.8", "1.1.1.1", "172.15.255.255", "172.32.0.1", "100.63.255.255", "100.128.0.1", "93.184.216.34", "11.0.0.1", "169.253.1.1"])(
    "accepte l'IPv4 publique %s",
    (ip) => {
      expect(isPublicIp(ip)).toBe(true);
    },
  );

  it.each([
    "::", "::1", "fe80::1", "febf::1", "fc00::1", "fd12:3456:789a::1", "fec0::1", "ff02::1", "ff00::",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.5", "::ffff:169.254.169.254", "::ffff:c0a8:0101",
    "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe", "64:ff9b:1::1", "2002:7f00:1::1", "2002:a9fe:a9fe::1", "2001:db8::1", "2001::1", "2001:10::1",
    "::127.0.0.1", "::10.0.0.1", "0:0:0:0:0:0:0:1", "[::1]",
  ])("refuse l'IPv6 %s", (ip) => {
    expect(isPublicIp(ip.replace(/^\[|\]$/g, ""))).toBe(false);
  });

  it.each(["2606:4700:4700::1111", "2a00:1450:4001:80b::200e", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"])(
    "accepte l'IPv6 publique %s",
    (ip) => {
      expect(isPublicIp(ip)).toBe(true);
    },
  );

  it.each(["999.1.1.1", "abc", "1.2.3", "1.2.3.4.5", "::g", "1::2::3", "fe80::1%eth0", "", "01.2.3.4", "256.0.0.1"])(
    "considère %j comme non public (donnée invalide)",
    (ip) => {
      expect(isPublicIp(ip)).toBe(false);
    },
  );
});

describe("SSRF : forme de l'URL", () => {
  const blocked: [string, string][] = [
    ["file:///etc/passwd", "blocked_scheme"],
    ["ftp://exemple.test/", "blocked_scheme"],
    ["javascript:alert(1)", "blocked_scheme"],
    ["gopher://exemple.test/", "blocked_scheme"],
    ["http://user:secret@exemple.test/", "blocked_credentials"],
    ["http://localhost/", "blocked_host"],
    ["http://LOCALHOST./admin", "blocked_host"],
    ["http://app.localhost/", "blocked_host"],
    ["http://metadata.google.internal/computeMetadata/v1/", "blocked_host"],
    ["http://service.internal/", "blocked_host"],
    ["http://imprimante.local/", "blocked_host"],
    ["http://127.0.0.1/", "blocked_address"],
    ["http://2130706433/", "blocked_address"], // 127.0.0.1 en décimal
    ["http://0x7f.0.0.1/", "blocked_address"], // hexadécimal
    ["http://0177.0.0.1/", "blocked_address"], // octal
    ["http://127.1/", "blocked_address"], // forme abrégée
    ["http://[::1]/", "blocked_address"],
    ["http://[::ffff:127.0.0.1]/", "blocked_address"],
    ["http://169.254.169.254/latest/meta-data/", "blocked_address"],
    ["http://10.0.0.5/", "blocked_address"],
    ["http://192.168.1.1/", "blocked_address"],
    ["http://exemple.test:22/", "blocked_port"],
    ["http://exemple.test:8080/", "blocked_port"],
    ["https://exemple.test:6379/", "blocked_port"],
    ["pas une url", "invalid_url"],
    ["", "invalid_url"],
    [`https://exemple.test/${"a".repeat(2100)}`, "invalid_url"],
  ];
  it.each(blocked)("refuse %s (%s)", (url, reason) => {
    try {
      validateUrlShape(url);
      expect.unreachable(`${url} aurait dû être refusée`);
    } catch (e) {
      expect(e).toBeInstanceOf(UnsafeDestinationError);
      expect((e as UnsafeDestinationError).reason).toBe(reason);
    }
  });

  it.each(["https://exemple.test/", "http://exemple.test", "https://www.exemple.test/a/b?x=1#y", "http://xn--caf-dma.test/", "https://8.8.8.8/"])(
    "accepte %s",
    (url) => {
      expect(validateUrlShape(url).hostname.length).toBeGreaterThan(0);
    },
  );

  it("n'ouvre un port ou un hôte privé que sur liste explicite", () => {
    expect(() => validateUrlShape("http://exemple.test:8080/", { allowedPorts: [80, 8080] })).not.toThrow();
    expect(() => validateUrlShape("http://127.0.0.1:8080/", { allowedPorts: [8080] })).toThrow(UnsafeDestinationError);
    expect(() => validateUrlShape("http://127.0.0.1:8080/", { allowedPorts: [8080], allowPrivateHosts: ["127.0.0.1"] })).not.toThrow();
    // la liste ne vaut que pour l'hôte nommé
    expect(() => validateUrlShape("http://localhost:8080/", { allowedPorts: [8080], allowPrivateHosts: ["127.0.0.1"] })).toThrow(UnsafeDestinationError);
  });
});

describe("SSRF : résolution DNS", () => {
  const url = (h: string) => new URL(`https://${h}/`);

  it("accepte un domaine qui résout vers des adresses publiques", async () => {
    await expect(resolvePublicAddresses(url("exemple.test"), async () => ["93.184.216.34", "2606:4700:4700::1111"])).resolves.toHaveLength(2);
  });

  it("refuse un domaine public qui résout vers une adresse interne (contournement par DNS)", async () => {
    for (const bad of ["127.0.0.1", "10.0.0.7", "169.254.169.254", "::1", "fd00::1", "192.168.0.10"]) {
      await expect(resolvePublicAddresses(url("pirate.test"), async () => [bad])).rejects.toMatchObject({ reason: "blocked_address" });
    }
  });

  it("refuse une réponse mixte : une seule adresse interne suffit", async () => {
    await expect(resolvePublicAddresses(url("pirate.test"), async () => ["93.184.216.34", "10.0.0.1"])).rejects.toBeInstanceOf(UnsafeDestinationError);
  });

  it("signale un domaine introuvable ou un DNS indisponible", async () => {
    await expect(resolvePublicAddresses(url("vide.test"), async () => [])).rejects.toBeInstanceOf(DnsError);
    await expect(
      resolvePublicAddresses(url("panne.test"), async () => {
        throw new DnsError("temporary", "SERVFAIL");
      }),
    ).rejects.toMatchObject({ kind: "temporary" });
  });

  it("vérifie directement une IP littérale sans appeler le DNS", async () => {
    let calls = 0;
    const resolver = async () => {
      calls++;
      return ["93.184.216.34"];
    };
    await expect(resolvePublicAddresses(new URL("http://10.0.0.1/"), resolver)).rejects.toBeInstanceOf(UnsafeDestinationError);
    await expect(resolvePublicAddresses(new URL("http://8.8.8.8/"), resolver)).resolves.toEqual(["8.8.8.8"]);
    expect(calls).toBe(0);
  });

  it("n'exempte un hôte interne que s'il est nommé dans la politique", async () => {
    const policy = { allowPrivateHosts: ["site.fixture.test"] };
    await expect(resolvePublicAddresses(url("site.fixture.test"), async () => ["127.0.0.1"], policy)).resolves.toEqual(["127.0.0.1"]);
    await expect(resolvePublicAddresses(url("autre.fixture.test"), async () => ["127.0.0.1"], policy)).rejects.toBeInstanceOf(UnsafeDestinationError);
  });
});
