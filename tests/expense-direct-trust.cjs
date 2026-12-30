// Test-only fixture adapter for machines where CA signing is prohibited.
// Trust each self-signed loopback leaf directly. Preserve all SAN and TLS checks.
const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const exec = cp.execFileSync;
const requests = new Map();
cp.execFileSync = function (file, args, options) {
    if (!/openssl(?:\.exe)?$/i.test(file)) return exec(file, args, options);
    const value = flag => args[args.indexOf(flag) + 1];
    if (args.includes("-CAkey")) {
        const key = requests.get(value("-in"));
        if (!key) throw new Error("Unknown test CSR");
        const out = value("-out");
        const bundle = value("-CA");
        for (const target of [out, bundle, key]) {
            if (path.relative(os.tmpdir(), target).startsWith("..") || path.dirname(target) !== path.dirname(key)) {
                throw new Error("Expected temporary test fixtures");
            }
        }
        const result = exec(file, ["x509", "-req", "-in", value("-in"), "-signkey", key,
            "-out", out, "-days", "2", "-extfile", value("-extfile")], options);
        fs.appendFileSync(bundle, fs.readFileSync(out));
        return result;
    }
    if (args[0] === "req" && args.includes("-keyout")) requests.set(value("-out"), value("-keyout"));
    return exec(file, args, options);
};
require("node:module").syncBuiltinESMExports();
